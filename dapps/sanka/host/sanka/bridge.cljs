(ns sanka.bridge
  "Reviewed host bridge for the owner-internal Android provider (ADR 0051 C1b-3).

  This namespace does not implement admission, consent, sealing, signing or inference.  It binds
  the already-tested `sanka.provider` adapter to injected host boundaries: an outbound-only
  mailbox transport, device facts, device-local inference, a non-exportable node signer and the
  Offer's host-held X25519 seal key.  A bridge request is a closed map and can only name an origin
  in the host's configured mailbox allowlist.

  The Android host that eventually calls this bridge must live outside `network.awai.murakumo`;
  `network.awai.sanka` is also not changed.  The bridge is a reviewable host-side seam, not an
  installed APK or a claim of Keystore/device acceptance."
  (:require [sanka.provider :as provider]))

(def ^:private bridge-keys
  #{:kind :offer-json :offer-state :person-chose :consent :seen :facts :now-seconds
    :ledger-head :engine :origin :timeout-ms})

(def ^:private boundary-keys #{:transport :inference :signer :seal-private})
(def ^:private transport-keys #{:post! :subscribe!})
(def ^:private inference-keys #{:infer})
(def ^:private signer-keys #{:did :sign})
(def ^:private fact-keys
  #{:battery-percent :charging :thermal-status :metered :active-orders :orders-today
    :already-run})

(defn- refuse [code]
  (throw (ex-info (name code) {:code code})))

(defn- plain? [value]
  (and (map? value)
       (every? #(keyword? %) (keys value))))

(defn- exact-keys? [wanted value]
  (and (plain? value) (= wanted (set (keys value)))))

(defn- nonempty-string? [value]
  (and (string? value) (pos? (count value))))

(defn- host-boundary [name value allowed]
  (when-not (and (map? value) (= allowed (set (keys value))))
    (refuse (keyword "bridge" (str name "-invalid"))))
  value)

(defn- require-fn! [m key code]
  (when-not (fn? (get m key)) (refuse code)))

(defn- checked-origin! [origins value]
  (when-not (and (nonempty-string? value) (contains? origins value))
    (refuse :bridge/origin-not-allowed))
  value)

(defn- allowed-origins [origins]
  (when-not (and (sequential? origins) (seq origins)
                 (every? nonempty-string? origins))
    (refuse :bridge/origins-invalid))
  (set origins))

(defn- checked-request!
  [{:keys [offer-json offer-state person-chose consent seen facts now-seconds ledger-head
           engine timeout-ms origin]} request]
  (when-not (exact-keys? bridge-keys request) (refuse :bridge/request-invalid))
  (when-not (= "provider.poll-once/1" (:kind request)) (refuse :bridge/request-invalid))
  (when-not (nonempty-string? offer-json) (refuse :bridge/request-invalid))
  (when-not (nonempty-string? offer-state) (refuse :bridge/request-invalid))
  (when-not (boolean? person-chose) (refuse :bridge/request-invalid))
  (when-not (and (map? consent) (instance? cljs.core/Atom seen))
    (refuse :bridge/request-invalid))
  (when-not (and (map? facts) (every? #(contains? fact-keys %) (keys facts))
                 (integer? now-seconds) (pos? now-seconds)
                 (nonempty-string? ledger-head) (map? engine))
    (refuse :bridge/request-invalid))
  (when (and timeout-ms
             (not (and (integer? timeout-ms) (<= 1 timeout-ms 300000))))
    (refuse :bridge/request-invalid))
  (when-not (nonempty-string? origin) (refuse :bridge/origin-not-allowed))
  request)

(defn- decode-offer! [offer-json origin]
  (let [{:keys [offer offer-cid consent]} (provider/decode-offer offer-json)]
    (when-not (= origin (get-in offer [:mailbox :origin]))
      (refuse :bridge/origin-not-allowed))
    {:offer offer :offer-cid offer-cid :consent consent}))

(defn- runtime-for
  [{:keys [offer offer-cid consent offer-state person-chose seen facts now-seconds ledger-head
           engine timeout-ms origin]} decoded boundaries]
  (let [transport (host-boundary "transport" (:transport boundaries) transport-keys)
        inference (host-boundary "inference" (:inference boundaries) inference-keys)
        signer (host-boundary "signer" (:signer boundaries) signer-keys)]
    (require-fn! transport :post! :bridge/transport-invalid)
    (require-fn! transport :subscribe! :bridge/transport-invalid)
    (require-fn! inference :infer :bridge/inference-invalid)
    (require-fn! signer :sign :bridge/signer-invalid)
    (when-not (and (some? (:seal-private boundaries))
                   (not (string? (:seal-private boundaries))))
      (refuse :bridge/seal-private-invalid))
    {:offer offer
     :offer-cid offer-cid
     :seal-private (:seal-private boundaries)
     :offer-state offer-state
     :person-chose person-chose
     :consent consent
     :seen seen
     :facts facts
     :now-seconds now-seconds
     :ledger-head ledger-head
     :engine engine
     :origin origin
     :timeout-ms timeout-ms
     :post! (:post! transport)
     :subscribe! (:subscribe! transport)
     :inference (fn [request] ((:infer inference) request))
     :signer signer}))

(defn poll-once
  "Accept one bridge request and perform at most one outbound mailbox poll.

  `request` is the closed map accepted by `checked-request!`.  `boundaries` has exactly
  `:transport`, `:inference`, `:signer` and `:seal-private`; each function-bearing boundary is a
  closed map.  The provider adapter receives the exact validated offer/order objects and performs
  every decision.  The bridge does not expose an inference, signer, post or subscribe function to
  callers."
  [{:keys [origins]} boundaries request]
  (let [allowed (allowed-origins origins)
        request (checked-request! request request)
        _ (checked-origin! allowed (:origin request))
        decoded (decode-offer! (:offer-json request) (:origin request))
        _ (host-boundary "boundaries" boundaries boundary-keys)
        _ (when-not (= (:consent request) (:consent decoded))
            (refuse :bridge/consent-mismatch))
        runtime (runtime-for (merge request decoded) decoded boundaries)]
    (provider/poll-once runtime)))

(defn visible-consent
  "Return the provider's visible consent record for a configured Offer.  This is a read-only
  projection: it never records a person's choice and never opens a mailbox connection."
  [{:keys [origins]} offer-json origin]
  (let [allowed (allowed-origins origins)]
    (checked-origin! allowed origin)
    (when-not (nonempty-string? offer-json) (refuse :bridge/request-invalid))
    (provider/consent-record (:offer (decode-offer! offer-json origin)))))

(defn pause
  "Delegate an Offer pause to the provider adapter.  The bridge keeps no separate state machine."
  [state]
  (provider/pause state))

(defn publish
  "Delegate an explicit person's publish choice to the provider adapter.

  The Offer JSON is decoded through the same origin-checked boundary as `poll-once`, so the
  host never parses or publishes an Offer outside the bridge's allowlist."
  [{:keys [origins]} offer-json origin state]
  (let [allowed (allowed-origins origins)
        _ (checked-origin! allowed origin)
        _ (when-not (nonempty-string? offer-json) (refuse :bridge/request-invalid))
        decoded (decode-offer! offer-json origin)]
    (provider/publish (:offer decoded) state)))

(defn withdraw
  "Delegate final Offer withdrawal to the provider adapter."
  [state]
  (provider/withdraw state))

