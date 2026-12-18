;; Provider adapter regression suite (C1b-3).  usage (from dapps/sanka):
;; nbb -cp src:host:test/host test/host/provider_test.cljs
(ns provider-test
  (:require [promesa.core :as p]
            [sanka.device :as device]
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
(def engine {:name "llama.cpp" :version "b6000" :digest (str "sha256:" (apply str (repeat 64 "e")))})
(def model {:revision "rev-1" :digest (str "sha256:" (apply str (repeat 64 "a")))})
(def ledger-head (str "b" (apply str (repeat 58 "e"))))
(def facts {:battery-percent 80 :charging true :thermal-status 1 :metered false
            :active-orders 0 :orders-today 3 :already-run false})

(defn- order-for [offer buyer now]
  (fake/make-order {:offer offer :buyer buyer :now-seconds now}))

(defn- async-check [name want promise]
  (p/then promise (fn [got]
                    (swap! checks inc)
                    (when-not (= want got)
                      (swap! failures conj (str name ": want " (pr-str want) " got " (pr-str got)))))))

(defn- offer-for [node buyer]
  (fake/make-offer {:node node :buyer buyer :origin origin :now-seconds now-seconds}))

(defn- sealed-order [offer seal-private buyer now & {:keys [tamper] :or {tamper identity}}]
  (let [order (order-for offer buyer now)
        order-cid (wire/cid-of (wire/canonical order))
        offer-cid (wire/cid-of (wire/canonical offer))
        reply-private (sanka.hpke/generate-private)
        reply {:topic (apply str (repeat 32 "2"))
               :seal-key (wire/seal-key-text (sanka.hpke/raw-public
                                               (sanka.hpke/private-key reply-private)))}
        envelope {:kind wire/order-kind :offer offer-cid :order order :order-cid order-cid
                  :prompt "Summarise the week." :reply reply}
        document (tamper envelope)]
    {:order order
     :order-cid order-cid
     :offer-cid offer-cid
     :message (:message (wire/seal (:seal-key offer) (wire/order-info offer-cid) document))}))

(defn- runtime [offer seal-private signer & {:keys [facts now inference]
                                            :or {facts facts now now-seconds}}]
  (let [offer-cid (wire/cid-of (wire/canonical offer))]
    {:offer offer :offer-cid offer-cid :seal-private seal-private
     :offer-state "offered" :seen (atom #{}) :signer signer
     :person-chose true
     :consent (provider/consent-record offer)
     :engine engine :ledger-head ledger-head :facts facts :now-seconds now
     :inference (or inference (fn [_] (p/resolved {:text "Three meetings."
                                                   :measured {:prompt-tokens 0
                                                              :completion-tokens 4
                                                              :started-at now
                                                              :finished-at now}})))}))

(defn- model-counter []
  (let [calls (atom 0)]
    [calls (fn [_] (swap! calls inc)
             (p/resolved {:text "Three meetings."
                          :measured {:prompt-tokens 0 :completion-tokens 4
                                     :started-at now-seconds :finished-at now-seconds}}))]))

(p/let [node (wire/p256-key)
        buyer (wire/ed25519-key)
        {:keys [offer seal-private]} (offer-for node buyer)
        signer (wire/p256-signer node)
        [calls inference] (model-counter)
        rt (runtime offer seal-private signer :inference inference)
        {:keys [message]} (sealed-order offer seal-private buyer now-seconds)
        served (provider/process-message rt message)
        reply (:result served)
        again (p/then (p/resolved true)
                      (fn [_] (provider/process-message rt message)))]
  (check "visible consent excludes prompt and reply key" false
         (let [consent (provider/consent-record offer)]
           (or (contains? consent :prompt) (contains? consent :reply-key))))
  (check "publish needs explicit person choice" "offer/person-did-not-choose"
         (:error (provider/publish offer {:state "draft"})))
  (check "publish accepts explicit choice" "offered"
         (:state (provider/publish offer {:state "draft" :person-chose true})))
  (check "an offer JSON decodes into an owner-internal consent record" true
         (let [decoded (provider/decode-offer (wire/canonical-string offer))]
           (and (= (:offer-cid decoded) (wire/cid-of (wire/canonical offer)))
                (= "prompt" (first (:data-categories (:consent decoded)))))))
  (check "pause stops future work" "paused" (:state (provider/pause {:state "offered"})))
  (check "withdraw is final" "withdrawn" (:state (provider/withdraw {:state "offered"})))
  (check "a valid P-256 order is accepted" true (:admitted reply))
  (check "one valid order makes one model call" 1 @calls)
  (check "the duplicate CID makes no second call" nil (:result again))
  (check "still one model call after duplicate" 1 @calls)
  (check "the same result is sealed back to the same origin"
         (str origin "/" (apply str (repeat 32 "2")))
         (:url reply))
  (check "reply is base64url ciphertext" true
         (boolean (re-matches #"[A-Za-z0-9_-]+" (:body reply)))))

(p/let [node (wire/ed25519-key) buyer (wire/ed25519-key)
        {:keys [offer seal-private]} (offer-for node buyer)
        [calls inference] (model-counter)
        rt (runtime offer seal-private (wire/ed25519-signer node) :inference inference)
        {:keys [message]} (sealed-order offer seal-private buyer now-seconds)
        served (provider/process-message rt message)]
    (check "Ed25519 remains accepted" true (:admitted (:result served)))
    (check "Ed25519 makes one model call" 1 @calls))

(p/let [node (wire/p256-key) buyer (wire/ed25519-key)
        {:keys [offer seal-private]} (offer-for node buyer)
        signer (wire/p256-signer node)
        wrong (wire/p256-key)
        [calls inference] (model-counter)
        rt (runtime offer seal-private (wire/p256-signer wrong) :inference inference)
        {:keys [message]} (sealed-order offer seal-private buyer now-seconds)
        served (provider/process-message rt message)]
    (check "a node signer with the wrong did is refused before inference" nil
           (:result served))
    (check "wrong node key makes zero model calls" 0 @calls)
    (let [signed (wire/sign-document-with signer {:kind "test" :x 1})
          raw (wire/unb64u (:signature signed))
          changed (js/Buffer.from raw)
          _ (aset changed 0 (bit-xor (aget changed 0) 1))
          flipped (assoc signed :signature (wire/b64u changed))]
      (check "tampered signature fails verification" false (wire/signature-ok? flipped)))
    (check "wrong P-256 did key fails verification" false
           (wire/signature-ok? (assoc (wire/sign-document-with signer {:kind "test" :x 1})
                                      :signer (:did wrong))))
    (check "an unknown did:key type is not accepted" nil
           (wire/did-key-type "did:key:zQ3shokFTS3brHcDQrn82RUDfCZESWL1ZdCEJwekUDPQiYBme")))

(p/let [node (wire/p256-key) buyer (wire/ed25519-key)
        {:keys [offer seal-private]} (offer-for node buyer)
        signer (wire/p256-signer node)
        [calls inference] (model-counter)
        rt (runtime offer seal-private signer :inference inference)
        {:keys [message]} (sealed-order offer seal-private buyer now-seconds)
        served (provider/process-message rt (str (subs message 0 (dec (count message)))
                                                  (if (= \A (last message)) "B" "A")))]
    (check "tampered ciphertext is ignored" nil (:result served))
    (check "tampered ciphertext makes zero model calls" 0 @calls))

(p/let [node (wire/p256-key) buyer (wire/ed25519-key)
        other-buyer (wire/ed25519-key)
        {:keys [offer seal-private]} (offer-for node buyer)
        signer (wire/p256-signer node)
        [calls inference] (model-counter)
        rt (runtime offer seal-private signer :inference inference)
        {:keys [message]} (sealed-order offer seal-private other-buyer now-seconds)
        served (provider/process-message rt message)]
    (check "a buyer outside the offer allowlist is refused" nil (:result served))
    (check "non-allowlisted buyer makes zero model calls" 0 @calls))

(p/let [node (wire/p256-key) buyer (wire/ed25519-key)
        {:keys [offer seal-private]} (offer-for node buyer)
        signer (wire/p256-signer node)
        [calls inference] (model-counter)
        rt (runtime offer seal-private signer :inference inference)
        {:keys [message]} (sealed-order offer seal-private buyer now-seconds :tamper #(assoc-in % [:order :order-cid] "bad"))
        served (provider/process-message rt message)]
    (check "malformed order CID is refused" nil (:result served))
    (check "malformed order CID makes zero model calls" 0 @calls))

(p/let [node (wire/p256-key) buyer (wire/ed25519-key)
        {:keys [offer seal-private]} (offer-for node buyer)
        signer (wire/p256-signer node)
        [calls inference] (model-counter)
        rt (runtime offer seal-private signer :inference inference)
        {:keys [message]} (sealed-order offer seal-private buyer now-seconds :tamper #(assoc-in % [:reply :origin] "https://evil.example"))
        served (provider/process-message rt message)]
    (check "a reply naming another origin is refused" nil (:result served))
    (check "wrong reply origin makes zero model calls" 0 @calls))

(p/let [node (wire/p256-key) buyer (wire/ed25519-key)
        {:keys [offer seal-private]} (offer-for node buyer)
        signer (wire/p256-signer node)
        [calls inference] (model-counter)
        rt (runtime offer seal-private signer :inference inference)
        {:keys [message]} (sealed-order offer seal-private buyer now-seconds :tamper #(assoc-in % [:reply :topic] (get-in offer [:mailbox :topic])))
        served (provider/process-message rt message)]
    (check "reply to the offer's own topic is refused" nil (:result served))
    (check "wrong reply topic makes zero model calls" 0 @calls))

(p/let [node (wire/p256-key) buyer (wire/ed25519-key)
        {:keys [offer seal-private]} (offer-for node buyer)
        signer (wire/p256-signer node)
        [calls inference] (model-counter)
        rt (runtime offer seal-private signer :inference inference)
        {:keys [message]} (sealed-order offer seal-private buyer now-seconds)
        posted (atom [])
        subscribed (atom [])
        polled (provider/poll-once (assoc rt
                                         :post! (fn [reply] (swap! posted conj reply) 200)
                                         :subscribe! (fn [_ _ cb _]
                                                       (swap! subscribed conj :poll)
                                                       (p/resolved (cb message)))))]
  (check "one outbound poll produces one same-origin post" 1 (count @posted))
  (check "one accepted order makes one model call through polling" 1 @calls)
  (check "polling uses the injected outbound mailbox boundary" 1 (count @subscribed))
  (check "polling result is not persisted as prompt or output" false
         (let [p (first @posted)]
           (or (.includes (:body p) "Summarise")
               (.includes (:body p) "Three meetings.")
               (.includes (pr-str polled) "Summarise")))))

(p/let [_ (p/all
           (for [[name bad-facts] [["low battery" (assoc facts :battery-percent 10)]
                                   ["not charging" (assoc facts :charging false)]
                                   ["too hot" (assoc facts :thermal-status 3)]
                                   ["metered" (assoc facts :metered true)]
                                   ["busy" (assoc facts :active-orders 1)]
                                   ["daily cap" (assoc facts :orders-today 20)]]]
             (p/let [node (wire/p256-key) buyer (wire/ed25519-key)
                     {:keys [offer seal-private]} (offer-for node buyer)
                     signer (wire/p256-signer node)
                     [calls inference] (model-counter)
                     rt (runtime offer seal-private signer :facts bad-facts :inference inference)
                     {:keys [message]} (sealed-order offer seal-private buyer now-seconds)
                     served (provider/process-message rt message)]
               (check (str name " is refused") nil (:result served))
               (check (str name " makes zero model calls") 0 @calls))))]
  (p/let [node (wire/p256-key) buyer (wire/ed25519-key)
          {:keys [offer seal-private]} (offer-for node buyer)
          signer (wire/p256-signer node)
          [calls inference] (model-counter)
          rt (runtime offer seal-private signer :inference inference)
          {:keys [message]} (sealed-order offer seal-private buyer now-seconds)
          paused (provider/process-message (assoc rt :offer-state "paused") message)
          withdrawn (provider/process-message (assoc rt :offer-state "withdrawn") message)
          expired (provider/process-message (runtime offer seal-private signer :now (+ now-seconds 1801) :inference inference) message)]
    (check "a paused offer refuses a new order" nil (:result paused))
    (check "a withdrawn offer refuses a new order" nil (:result withdrawn))
    (check "an expired order is refused" nil (:result expired))
    (check "paused, withdrawn or expired makes zero model calls" 0 @calls)))

(p/let [node (wire/p256-key) buyer (wire/ed25519-key)
        {:keys [offer seal-private]} (offer-for node buyer)
        signer (wire/p256-signer node)
        [calls inference] (model-counter)
        rt (runtime offer seal-private signer :inference inference)
        {:keys [message]} (sealed-order offer seal-private buyer now-seconds)
        refused (provider/process-message (dissoc rt :person-chose) message)
        bad (provider/process-message (assoc rt :consent (assoc (:consent rt) :origin "https://evil.example")) message)]
    (check "a runtime without recorded person consent refuses" nil (:result refused))
    (check "a runtime with changed visible consent refuses" nil (:result bad))
    (check "missing or changed consent makes zero model calls" 0 @calls))

(p/let [node (wire/p256-key) buyer (wire/ed25519-key)
        {:keys [offer seal-private]} (offer-for node buyer)
        signer {:did (:did node) :sign (fn [_] (js/Buffer.alloc 64))}
        [calls inference] (model-counter)
        rt (runtime offer seal-private signer :inference inference)
        {:keys [message]} (sealed-order offer seal-private buyer now-seconds)
        rejected (try (provider/process-message rt message)
                      (catch :default e (:code (ex-data e))))]
    (check "a signer returning an invalid signature is refused" :provider/receipt-signature rejected)
    (check "invalid signer output is caught after one inference boundary call" 1 @calls))

(js/process.on "unhandledRejection" (fn [e]
                                     (println "UNHANDLED" e)
                                     (swap! failures conj (str "unhandled " e))))
(js/setTimeout (fn []
                 (doseq [f @failures] (println "FAIL" f))
                 (println "provider checks" @checks "failures" (count @failures))
                 (js/process.exit (if (seq @failures) 1 0)))
               5000)
