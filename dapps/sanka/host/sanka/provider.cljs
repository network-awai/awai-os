(ns sanka.provider
  "Owner-internal Android mailbox provider adapter (ADR 0051 C1b-3).  It reuses `sanka.device`
  for admission, `sanka.wire` for canonical JSON, CIDs, HPKE and signatures, and `sanka.buyer`
  for the existing outbound HTTPS mailbox operations.  The Android host supplies device facts,
  a local inference call and a non-exportable node-key signer through narrow injected
  functions.  `network.awai.murakumo` keeps its zero-INTERNET PHI boundary; wiring this adapter
  into a separate authorized provider component remains an explicit Android gate."
  (:require [promesa.core :as p]
            [sanka.buyer :as buyer]
            [sanka.device :as device]
            [sanka.hpke :as hpke]
            [sanka.wire :as wire]))

(def ^:private owner-demand "owner-internal")
(def ^:private allowed-categories #{"prompt"})

(defn- refuse [code & [data]]
  (throw (ex-info (name code) (merge {:code code} data))))

(defn consent-record
  "The visible consent record for an offer.  It contains no prompt, output, reply key or
  receipt signature.  Publishing still requires the person's choice through
  `sanka.device/offer-transition`; this function never infers that choice."
  [offer]
  (let [checked (device/check-offer offer)]
    (when-not (:ok checked) (refuse :provider/offer-invalid {:errors (:errors checked)}))
    {:kind (:kind offer)
     :provider (:provider offer)
     :node (:node offer)
     :origin (get-in offer [:mailbox :origin])
     :topic (get-in offer [:mailbox :topic])
     :buyers (:buyers offer)
     :limits (:limits offer)
     :expires-at (:expires-at offer)
     :value-class (:value-class offer)
     :demand owner-demand
     :data-categories (vec allowed-categories)}))

(defn decode-offer
  "Decode and validate one `awai.compute-offer/1` JSON document.  The returned consent
  record is the data a native screen may show; this function does not grant consent."
  [text]
  (let [offer (try (wire/from-json text)
                   (catch :default _ (refuse :provider/offer-json)))]
    (when-not (map? offer) (refuse :provider/offer-json))
    (let [checked (device/check-offer offer)]
      (when-not (:ok checked)
        (refuse :provider/offer-invalid {:errors (:errors checked)}))
      {:offer offer
       :offer-cid (wire/cid-of (wire/canonical offer))
       :consent (consent-record offer)})))

(defn publish
  "Publish a draft only when the host records an explicit person choice."
  [offer state]
  (when-not (:ok (device/check-offer offer))
    (refuse :provider/offer-invalid))
  (let [current (if (map? state) state {:state "draft"})
        state-name (or (:state current) (:offer-state state) "draft")
        chosen? (or (true? (:person-chose state)) (true? (:person-chose current)))]
    (when-not chosen? (refuse :provider/person-did-not-choose))
    (if (= state-name "draft")
      (device/offer-transition state-name "publish" {:person-chose chosen?})
      {:state state-name})))

(defn pause [state]
  (device/offer-transition (or (:state state) (:offer-state state)) "pause" {}))

(defn withdraw [state]
  (device/offer-transition (or (:state state) (:offer-state state)) "withdraw" {}))

(defn- order-policy-ok? [order]
  (let [categories (:data-categories order)]
    (and (= owner-demand (:demand order))
         (sequential? categories)
         (= 1 (count categories))
         (= "prompt" (first categories)))))

(defn- canonical-order-cid [order]
  (try (wire/cid-of (wire/canonical order)) (catch :default _ nil)))

(defn- checked-order [offer offer-cid document]
  (let [order (:order document)
        cid (canonical-order-cid order)]
    (and (map? order)
         (string? cid)
         (= cid (:order-cid document))
         (:ok (device/check-order-envelope offer offer-cid document)))))

(defn- valid-reply [offer document]
  (let [reply (:reply document)
        origin (get-in offer [:mailbox :origin])]
    (and (map? reply)
         (string? (:topic reply))
         (not= (:topic reply) (get-in offer [:mailbox :topic]))
         (or (nil? (:origin reply)) (= origin (:origin reply))))))

(defn- reply-key-ok? [document]
  (try
    (let [raw (wire/seal-key-bytes (get-in document [:reply :seal-key]))]
      (and (= 32 (.-length raw))
           (some? (hpke/setup-sender raw (js/Buffer.from "awai.compute-order/1" "utf8")))))
    (catch :default _ false)))

(defn- fresh-order? [offer document now-seconds]
  (let [order (:order document)]
    (and (integer? (:expires-at order))
         (< now-seconds (:expires-at order))
         (<= (:expires-at order) (:expires-at offer)))))

(defn- signer-ok? [offer signer]
  (and (map? signer)
       (= (:did signer) (:node offer))
       (fn? (:sign signer))))

(defn- key-type-ok? [signer]
  (let [contract (wire/key-type-contract)
        wanted (:accepted-did-key-types contract)
        actual (wire/did-key-type (:did signer))]
    (and (contains? wanted actual)
         (some? (wire/public-of-did (:did signer))))))

(defn- ledger-head-ok? [head]
  (and (string? head) (boolean (re-matches #"b[a-z2-7]{50,69}" head))))

(defn- preflight-ok? [runtime offer]
  (and (signer-ok? offer (:signer runtime))
       (key-type-ok? (:signer runtime))
       (= (:engine runtime) (:engine offer))
       (ledger-head-ok? (:ledger-head runtime))))

(defn- consent-ok? [runtime offer]
  (let [consent (:consent runtime)]
    (and (true? (:person-chose runtime))
         (map? consent)
         (= (:origin consent) (get-in offer [:mailbox :origin]))
         (= (:topic consent) (get-in offer [:mailbox :topic]))
         (= (:buyers consent) (:buyers offer)))))

(defn- admitted [offer offer-cid document facts]
  (if-not (checked-order offer offer-cid document)
    {:admit false :reason "device/envelope-invalid"}
    (let [order (:order document)
          result (device/admit-order offer "offered" order facts)]
      (if-not (:admit result)
        result
        (if (order-policy-ok? order)
          result
          {:admit false :reason "device/order-policy"})))))

(defn murakumo-inference
  "Adapt the existing device-local `packages/awai-inference` client to the provider's inference
  boundary.  The client is injected by the Android host; the provider never imports a network
  transport or reads a model directly.  The returned function calls `client.generate` once and
  converts its bounded result into the receipt measurements."
  [client]
  (fn [{:keys [prompt max-tokens]}]
    (let [started (quot (js/Date.now) 1000)]
      (p/then (.generate client #js {:prompt prompt :maxTokens max-tokens})
              (fn [result]
                (let [text (aget result "text")
                      tokens (aget result "outputTokens")
                      engine (aget result "engine")]
                  (when-not (and (string? text)
                                 (integer? tokens)
                                 (<= 0 tokens max-tokens)
                                 (= engine "llama.cpp"))
                    (refuse :provider/inference-result))
                  {:text text
                   :measured {:prompt-tokens 0
                              :completion-tokens tokens
                              :started-at started
                              :finished-at (quot (js/Date.now) 1000)}}))))))

(defn- result-for
  [{:keys [offer offer-cid signer engine ledger-head inference facts now-seconds] :as runtime}
   document context]
  (let [order (:order document)
        order-cid (:order-cid document)
        admitted-result (admitted offer offer-cid document (assoc facts :now now-seconds))]
    (if-not (:admit admitted-result)
      {:admitted false :reason (:reason admitted-result)}
      (if-not (preflight-ok? runtime offer)
        {:admitted false :reason "provider/preflight"}
        (p/then (inference {:prompt (:prompt document)
                            :max-tokens (:max-tokens order)
                            :model (:model order)
                            :engine (:engine offer)
                            :order-cid order-cid})
                (fn [inferred]
                 (let [output (:text inferred)
                        _ (when-not (string? output) (refuse :provider/inference-output))
                        measured (:measured inferred)
                        run {:engine engine
                             :input (wire/input-hash (wire/input-key context) (:prompt document))
                             :output (wire/output-cid output)
                             :ledger-head ledger-head
                             :measured measured}
                        built (device/receipt-body offer order order-cid run)]
                    (when-not (:ok built) (refuse :provider/receipt-body))
                    (let [receipt (wire/sign-document-with signer (:receipt built))]
                      (when-not (wire/signature-ok? receipt)
                        (refuse :provider/receipt-signature))
                      {:admitted true
                       :outcome {:output output :receipt receipt}}))))))))

(defn- sealed-result [runtime document context]
  (let [offer (:offer runtime)
        offer-cid (:offer-cid runtime)
        order-cid (:order-cid document)
        reply (:reply document)
        served (result-for runtime document context)]
    (p/then served
            (fn [result]
              (let [outcome (:outcome result)
                    envelope (:envelope (device/result-envelope offer-cid order-cid outcome))
                    sealed (wire/seal (:seal-key reply)
                                      (wire/result-info offer-cid order-cid) envelope)]
                {:url (str (get-in offer [:mailbox :origin]) "/" (:topic reply))
                 :headers {"content-type" "text/plain"
                           "x-expires" (str (min (:expires-at (:order document))
                                                  (+ (:now-seconds runtime) 3600)))}
                 :body (:message sealed)
                 :order-cid order-cid
                 :admitted (:admitted result)})))))

(defn process-message
  "Process one ciphertext.  `:seen` is an atom containing order CIDs and is updated before a model
  call.  `:inference` is the local boundary and `:signer` is the non-exportable node-key
  boundary.  Returns nil for malformed, invalid, duplicate or paused input.  The returned
  result holds only the sealed reply and redacted metadata."
  [{:keys [offer offer-cid offer-state offer-state-fn seen inference facts now-seconds]
    :as runtime} message]
  (let [state (if offer-state-fn (offer-state-fn) offer-state)
        offer-cid-check (try (wire/cid-of (wire/canonical offer)) (catch :default _ nil))
        origin-ok? (or (nil? (:origin runtime))
                       (= (:origin runtime) (get-in offer [:mailbox :origin])))
        opened (when (and (:ok (device/check-offer offer))
                          origin-ok?
                          (consent-ok? runtime offer)
                          (= "offered" state)
                          (= offer-cid offer-cid-check)
                          (instance? cljs.core/Atom seen))
                 (wire/open-canonical (:seal-private runtime)
                                      (wire/order-info offer-cid) message))]
    (when-let [{:keys [document context]} opened]
      (let [order-cid (:order-cid document)
            valid? (and (checked-order offer offer-cid document)
                        (valid-reply offer document)
                        (reply-key-ok? document)
                        (fresh-order? offer document now-seconds)
                        (order-policy-ok? (:order document))
                        (preflight-ok? runtime offer)
                        (true? (:admit (admitted offer offer-cid document
                                                  (assoc facts :now now-seconds)))))]
        (when (and valid?
                   (not (contains? @seen order-cid))
                   (compare-and-set! seen @seen (conj @seen order-cid)))
          (p/then (sealed-result runtime document context)
                  (fn [reply] {:result reply :order-cid order-cid})))))))

(defn- post-result [runtime reply]
  ((or (:post! runtime) buyer/post!) reply))

(defn- subscribe-topic [runtime origin topic on-message timeout-ms]
  ((or (:subscribe! runtime) buyer/subscribe!) origin topic on-message timeout-ms))

(defn poll-once
  "Run one outbound mailbox poll through the existing buyer stream.  A result is posted only
  after the message passed all checks and the CID is marked before the model call."
  [{:keys [offer offer-state origin seen on-message timeout-ms] :as runtime}]
  (when (and (:ok (device/check-offer offer))
             (= offer-state "offered")
             (consent-ok? runtime offer)
             (or (nil? origin) (= origin (get-in offer [:mailbox :origin])))
             (instance? cljs.core/Atom seen))
    (subscribe-topic
     runtime
     (get-in offer [:mailbox :origin]) (get-in offer [:mailbox :topic])
     (fn [message]
       (p/then (process-message runtime message)
               (fn [processed]
                 (when-let [reply (:result processed)]
                   (let [cid (:order-cid processed)]
                     (when on-message
                       (on-message {:event "accepted" :order-cid cid
                                    :origin (get-in offer [:mailbox :origin])
                                    :topic (get-in offer [:mailbox :topic])}))
                     (post-result runtime reply))))))
     (or timeout-ms 30000))))

(defn poll
  "Poll until the host's state function reports a non-offered state.  The state is read before
  every outbound poll so pause and withdraw close the next connection without another request."
  [{:keys [offer-state-fn] :as runtime}]
  (p/loop []
    (let [state (if offer-state-fn (offer-state-fn) (:offer-state runtime))]
      (if (and (consent-ok? runtime (:offer runtime))
               (= state "offered")
               (< (quot (js/Date.now) 1000) (:expires-at (:offer runtime))))
        (p/then (poll-once (assoc runtime :offer-state state)) (fn [_] (p/recur)))
        nil))))

(defn start
  "Start polling only after a successful, person-consented publish transition."
  [{:keys [offer] :as runtime} state]
  (let [transition (publish offer state)]
    (when-not (true? (:person-chose state))
      (refuse :provider/person-did-not-choose))
    (when (= "offered" (:state transition))
      (poll (assoc runtime :offer-state "offered")))))
