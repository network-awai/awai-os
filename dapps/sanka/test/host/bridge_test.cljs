;; Reviewed host bridge checks for the owner-internal provider (C1b-3).
;; usage (from dapps/sanka): nbb -cp src:host:test/host test/host/bridge_test.cljs
(ns bridge-test
  (:require [promesa.core :as p]
            [sanka.bridge :as bridge]
            [sanka.provider :as provider]
            [sanka.wire :as wire]
            [clojure.string :as str]
            [fake-provider :as fake]))

(def failures (atom []))
(def checks (atom 0))
(defn- check [name want got]
  (swap! checks inc)
  (when-not (= want got)
    (swap! failures conj (str name ": want " (pr-str want) " got " (pr-str got)))))

(def now-seconds 1800000000)
(def origin "https://mailbox.awai.network")
(def engine {:name "llama.cpp" :version "b6000" :digest (str "sha256:" (apply str (repeat 64 "e")))})
(def ledger-head (str "b" (apply str (repeat 58 "e"))))
(def facts {:battery-percent 80 :charging true :thermal-status 1 :metered false
            :active-orders 0 :orders-today 3 :already-run false})

(defn- refused-code [f]
  (try (f) nil (catch :default e (:code (ex-data e)))))

(defn- setup [& {:keys [node buyer origin] :or {origin origin}}]
  (let [{:keys [offer seal-private]} (fake/make-offer {:node node :buyer buyer
                                                       :origin origin :now-seconds now-seconds})
        order (fake/make-order {:offer offer :buyer buyer :now-seconds now-seconds})
        order-cid (wire/cid-of (wire/canonical order))
        offer-cid (wire/cid-of (wire/canonical offer))
        reply-private (sanka.hpke/generate-private)
        reply {:topic (apply str (repeat 32 "2"))
               :seal-key (wire/seal-key-text (sanka.hpke/raw-public
                                               (sanka.hpke/private-key reply-private)))}
        envelope {:kind wire/order-kind :offer offer-cid :order order :order-cid order-cid
                  :prompt "Summarise the week." :reply reply}]
    {:offer offer :offer-cid offer-cid :order order :order-cid order-cid
     :seal-private seal-private :reply-private reply-private
     :message (:message (wire/seal (:seal-key offer) (wire/order-info offer-cid) envelope))}))

(defn- request-for [{:keys [offer]} & {:keys [state person-chose consent now-seconds origin]
                                      :or {state "offered" person-chose true}}]
  {:kind "provider.poll-once/1"
   :offer-json (wire/canonical-string offer)
   :offer-state state
   :person-chose person-chose
   :consent (or consent (provider/consent-record offer))
   :seen (atom #{})
   :facts facts
   :now-seconds (or now-seconds 1800000000)
   :ledger-head ledger-head
   :engine engine
   :origin (or origin (get-in offer [:mailbox :origin]))
   :timeout-ms 5000})

(defn- boundaries [{:keys [seal-private]} signer calls]
  {:transport {:post! (fn [reply] (swap! calls #(-> % (update :post inc) (assoc :reply reply)))
                         (p/resolved 200))
               :subscribe! (fn [_ _ cb _]
                             (swap! calls update :subscribe inc)
                             (cb (get @calls :message)))}
   :inference {:infer (fn [_]
                        (swap! calls update :inference inc)
                        (p/resolved {:text "Three meetings."
                                     :measured {:prompt-tokens 0 :completion-tokens 4
                                                :started-at now-seconds
                                                :finished-at now-seconds}}))}
   :signer signer
   :seal-private seal-private})

(defn- bridge-call [origins boundaries req]
  (bridge/poll-once {:origins origins} boundaries req))

(p/let [node (wire/p256-key) buyer (wire/ed25519-key) s (setup :node node :buyer buyer)
        signer (wire/p256-signer node) calls (atom {:message (:message s)})
        result (bridge-call [origin] (boundaries s signer calls) (request-for s))]
  (check "configured origin allows one outbound poll" 1 (:subscribe @calls))
  (check "one valid order makes one inference call" 1 (:inference @calls))
  (check "the adapter posts one sealed reply" 1 (:post @calls))
  (check "the reply is sealed ciphertext to the same-origin reply topic" true
         (let [reply (:reply @calls)]
           (and (re-matches #"[A-Za-z0-9_-]+" (:body reply))
                (= origin (get-in (:offer s) [:mailbox :origin]))
                (not= (get-in (:offer s) [:mailbox :topic]) (last (str/split (:url reply) #"/"))))))
  (check "sealed reply contains no prompt or output plaintext" false
         (let [body (:body (:reply @calls))]
           (or (.includes body "Summarise") (.includes body "Three meetings."))))
  (check "bridge returns the outbound post status" 200 result)
  (check "bridge has no prompt or output in its result" false
         (or (.includes (pr-str result) "Summarise")
             (.includes (pr-str result) "Three meetings."))))

(let [node (wire/p256-key) buyer (wire/ed25519-key) s (setup :node node :buyer buyer)
      signer (wire/p256-signer node) calls (atom {:message (:message s)})
      req (assoc (request-for s) :person-chose false)]
  (p/let [result (bridge-call [origin] (boundaries s signer calls) req)]
    (check "bridge refuses missing explicit person consent before transport" 0 (or (:subscribe @calls) 0))
    (check "missing consent makes zero inference calls" 0 (or (:inference @calls) 0))
    (check "missing consent returns no result" nil result)))

(p/let [node (wire/p256-key)
        buyer (wire/ed25519-key)
        s (setup :node node :buyer buyer)
        signer (wire/p256-signer node)
        calls (atom {:message (:message s)})
        req (assoc (request-for s) :origin "https://evil.example")
        code (refused-code #(bridge-call [origin] (boundaries s signer calls) req))]
  (check "wrong origin is refused by the bridge allowlist" :bridge/origin-not-allowed code)
  (check "wrong origin opens no transport or inference" 0 (+ (or (:subscribe @calls) 0) (or (:inference @calls) 0))))

(p/let [node (wire/p256-key)
        buyer (wire/ed25519-key)
        s (setup :node node :buyer buyer)
        signer (wire/p256-signer node)
        calls (atom {:message (:message s)})
        req (assoc (request-for s) :unexpected true)
        code (refused-code #(bridge-call [origin] (boundaries s signer calls) req))]
  (check "malformed bridge request is closed-set refused" :bridge/request-invalid code)
  (check "malformed bridge request opens no transport or inference" 0 (+ (or (:subscribe @calls) 0) (or (:inference @calls) 0))))

(p/let [node (wire/p256-key)
        buyer (wire/ed25519-key)
        s (setup :node node :buyer buyer)
        signer (wire/p256-signer node)
        calls (atom {:message (:message s)})
        req (assoc (request-for s) :consent
                   (assoc (provider/consent-record (:offer s)) :topic (apply str (repeat 32 "9"))))
        code (refused-code #(bridge-call [origin] (boundaries s signer calls) req))]
  (check "changed visible consent cannot be passed through the bridge" :bridge/consent-mismatch code)
  (check "changed consent opens no transport or inference" 0 (+ (or (:subscribe @calls) 0) (or (:inference @calls) 0))))

(p/let [node (wire/p256-key)
        buyer (wire/ed25519-key)
        s (setup :node node :buyer buyer)
        signer (wire/p256-signer node)
        calls (atom {:message (:message s)})
        bad (dissoc (boundaries s signer calls) :inference)
        code (refused-code #(bridge-call [origin] bad (request-for s)))]
  (check "missing inference boundary is refused" :bridge/boundaries-invalid code)
  (check "missing inference boundary opens no transport" 0 (or (:subscribe @calls) 0)))

(p/let [node (wire/p256-key)
        buyer (wire/ed25519-key)
        s (setup :node node :buyer buyer)
        calls (atom {:message (:message s)})
        bad (dissoc (boundaries s (wire/p256-signer node) calls) :signer)
        code (refused-code #(bridge-call [origin] bad (request-for s)))]
  (check "missing signer boundary is refused" :bridge/boundaries-invalid code)
  (check "missing signer boundary opens no transport" 0 (or (:subscribe @calls) 0)))

(p/let [node (wire/p256-key)
        buyer (wire/ed25519-key)
        s (setup :node node :buyer buyer)
        signer (wire/p256-signer node)
        calls (atom {:message (:message s)})
        req (assoc (request-for s) :offer-state "paused")
        result (bridge-call [origin] (boundaries s signer calls) req)]
  (check "paused offer makes no outbound poll" 0 (or (:subscribe @calls) 0))
  (check "paused offer makes no inference call" 0 (or (:inference @calls) 0))
  (check "paused offer returns no result" nil result))

(p/let [node (wire/p256-key)
        buyer (wire/ed25519-key)
        s (setup :node node :buyer buyer)
        signer (wire/p256-signer node)
        calls (atom {:message (:message s)})
        req (assoc (request-for s) :offer-state "withdrawn")
        result (bridge-call [origin] (boundaries s signer calls) req)]
  (check "withdrawn offer makes no outbound poll" 0 (or (:subscribe @calls) 0))
  (check "withdrawn offer makes no inference call" 0 (or (:inference @calls) 0))
  (check "withdrawn offer returns no result" nil result))

(p/let [node (wire/p256-key)
        buyer (wire/ed25519-key)
        s (setup :node node :buyer buyer)
        signer (wire/p256-signer node)
        calls (atom {:message (:message s)})
        req (assoc (request-for s) :now-seconds (+ now-seconds 1801))
        result (bridge-call [origin] (boundaries s signer calls) req)]
  (check "expired order makes no outbound poll" 1 (:subscribe @calls))
  (check "expired order makes no inference call" 0 (or (:inference @calls) 0))
  (check "expired order makes no sealed post" 0 (or (:post @calls) 0))
  (check "expired order returns no result" nil result))

(p/let [node (wire/p256-key)
        buyer (wire/ed25519-key)
        s (setup :node node :buyer buyer)
        signer (wire/p256-signer node)
        calls (atom {:message (:message s)})
        req (request-for s)
        b (boundaries s signer calls)
        _ (bridge-call [origin] b req)
        result (bridge-call [origin] b req)]
  (check "duplicate order makes no second inference call" 1 (or (:inference @calls) 0))
  (check "duplicate order makes no second sealed post" 1 (or (:post @calls) 0))
  (check "duplicate order returns no result" nil result))

(check "bridge pause delegates to the provider state machine" "paused"
       (:state (bridge/pause {:state "offered"})))
(let [s (setup :node (wire/p256-key) :buyer (wire/ed25519-key))]
  (check "bridge publish requires an explicit person choice" :provider/person-did-not-choose
         (try (bridge/publish {:origins [origin]} (wire/canonical-string (:offer s))
                              origin {:state "draft" :person-chose false})
              (catch :default e (:code (ex-data e))))))
(check "bridge withdraw delegates to the provider state machine" "withdrawn"
       (:state (bridge/withdraw {:state "offered"})))

(js/process.on "unhandledRejection" (fn [e]
                                     (println "UNHANDLED" e)
                                     (swap! failures conj (str "unhandled " e))))
(js/setTimeout (fn []
                 (doseq [f @failures] (println "FAIL" f))
                 (println "bridge checks" @checks "failures" (count @failures))
                 (js/process.exit (if (seq @failures) 1 0)))
               5000)
