;; Integration checks for the concrete host adapter maps feeding sanka.bridge.
;; usage (from dapps/sanka): nbb -cp src:host:test/host test/host/adapter_test.cljs
(ns adapter-test
  (:require [promesa.core :as p]
            [sanka.bridge :as bridge]
            [sanka.host :as host]
            [sanka.provider :as provider]
            [sanka.wire :as wire]
            [fake-provider :as fake]))

(def failures (atom []))
(def checks (atom 0))
(defn- check [name want got]
  (swap! checks inc)
  (when-not (= want got)
    (swap! failures conj (str name ": want " (pr-str want) " got " (pr-str got)))))

(def now-seconds 1800000000)
(def origin "https://mailbox.awai.network")
(def engine {:name "llama.cpp" :version "b6000"
             :digest (str "sha256:" (apply str (repeat 64 "e")))})
(def ledger-head (str "b" (apply str (repeat 58 "e"))))
(def facts {:battery-percent 80 :charging true :thermal-status 1 :metered false
            :active-orders 0 :orders-today 3 :already-run false})

(defn- refused-code [f]
  (try (f) nil (catch :default e (:code (ex-data e)))))

(defn- setup []
  (let [node (wire/p256-key)
        buyer (wire/ed25519-key)
        {:keys [offer seal-private]} (fake/make-offer {:node node
                                                       :buyer buyer
                                                       :origin origin :now-seconds now-seconds})
        order (fake/make-order {:offer offer :buyer buyer
                                :now-seconds now-seconds})
        order-cid (wire/cid-of (wire/canonical order))
        offer-cid (wire/cid-of (wire/canonical offer))
        reply-private (sanka.hpke/generate-private)
        reply {:topic (apply str (repeat 32 "2"))
               :seal-key (wire/seal-key-text
                          (sanka.hpke/raw-public (sanka.hpke/private-key reply-private)))}
        envelope {:kind wire/order-kind :offer offer-cid :order order :order-cid order-cid
                  :prompt "Summarise the week." :reply reply}]
    {:offer offer :offer-cid offer-cid :order order :order-cid order-cid
     :seal-private seal-private :node node :buyer buyer
     :message (:message (wire/seal (:seal-key offer)
                                   (wire/order-info offer-cid) envelope))}))

(defn- request-for [{:keys [offer]} message]
  {:kind "provider.poll-once/1"
   :offer-json (wire/canonical-string offer)
   :offer-state "offered"
   :person-chose true
   :consent (provider/consent-record offer)
   :seen (atom #{})
   :facts facts
   :now-seconds now-seconds
   :ledger-head ledger-head
   :engine engine
   :origin (get-in offer [:mailbox :origin])
   :timeout-ms 5000})

(p/let [s (setup)
        signer (wire/p256-signer (:node s))
        calls (atom {:subscribe 0 :post 0 :infer 0 :infer-args nil :post-args nil})
        adapters (host/bridge-adapters
                  {:post! (fn [origin topic body]
                            (swap! calls update :post inc)
                            (swap! calls assoc :post-args [origin topic body])
                            (p/resolved 200))
                   :subscribe! (fn [_ _ callback _]
                                 (swap! calls update :subscribe inc)
                                 (callback (:message s)))
                   :infer (fn [prompt max-tokens model engine]
                            (swap! calls update :infer inc)
                            (swap! calls assoc :infer-args [prompt max-tokens model engine])
                            (p/resolved #js {:text "Three meetings."
                                             :outputTokens 4
                                             :startedAt now-seconds
                                             :finishedAt now-seconds
                                             :engine "llama.cpp"}))
                   :sign signer
                   :did (:did signer)
                   :seal-private (:seal-private s)})]
  (let [result (bridge/poll-once {:origins [origin]} adapters
                                 (request-for s (:message s)))]
    (check "adapter map delegates one outbound poll" 1 (:subscribe @calls))
    (check "adapter map delegates one local inference" 1 (:infer @calls))
    (check "adapter map delegates one sealed post" 1 (:post @calls))
    (check "sealed reply is routed to same-origin port shape" true
           (let [[post-origin post-topic body] (:post-args @calls)]
             (and (= origin post-origin)
                  (= (apply str (repeat 32 "2")) post-topic)
                  (string? body)
                  (not (.includes body "Summarise"))
                  (not (.includes body "Three meetings")))))
    (check "local inference receives only bounded local fields" true
           (= ["Summarise the week." 64 "rev-1" "llama.cpp"] (:infer-args @calls)))
    (check "bridge returns the post status" 200 result)
    (check "bridge result has no plaintext" false
           (or (.includes (pr-str result) "Summarise")
               (.includes (pr-str result) "Three meetings")))))

(p/let [s (setup)
        calls (atom {:subscribe 0 :post 0 :infer 0})
        adapters (host/bridge-adapters
                  {:post! (fn [& _] (swap! calls update :post inc) 200)
                   :subscribe! (fn [& _] (swap! calls update :subscribe inc))
                   :infer (fn [& _] (swap! calls update :infer inc) nil)
                   :sign (wire/p256-signer (:node s))
                   :did (:did (wire/p256-signer (:node s)))
                   :seal-private (:seal-private s)})
        bad (assoc (request-for s (:message s))
                   :consent (assoc (provider/consent-record (:offer s))
                                   :topic (apply str (repeat 32 "9"))))]
  (let [code (refused-code #(bridge/poll-once {:origins [origin]} adapters bad))]
    (check "adapter map still passes provider consent validation" :bridge/consent-mismatch code)
    (check "invalid consent reaches no adapter" 0
           (+ (:subscribe @calls) (:post @calls) (:infer @calls)))))

(p/let [s (setup)
        calls (atom {:subscribe 0 :post 0 :infer 0})
        adapters (host/bridge-adapters
                  {:post! (fn [& _] (swap! calls update :post inc) 200)
                   :subscribe! (fn [& _] (swap! calls update :subscribe inc))
                   :infer (fn [& _] (swap! calls update :infer inc) nil)
                   :sign (wire/p256-signer (:node s))
                   :did (:did (wire/p256-signer (:node s)))
                   :seal-private (:seal-private s)})
        paused (assoc (request-for s (:message s)) :offer-state "paused")]
  (check "paused adapter request opens no transport" nil
         (bridge/poll-once {:origins [origin]} adapters paused))
  (check "paused adapter request makes no local inference" 0 (:infer @calls)))

(js/process.on "unhandledRejection" (fn [e]
                                     (println "UNHANDLED" e)
                                     (swap! failures conj (str "unhandled " e))))
(js/setTimeout (fn []
                 (doseq [f @failures] (println "FAIL" f))
                 (println "adapter checks" @checks "failures" (count @failures))
                 (js/process.exit (if (seq @failures) 1 0)))
               5000)
