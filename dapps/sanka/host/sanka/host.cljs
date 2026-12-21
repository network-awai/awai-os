(ns sanka.host
  "Host-side lifecycle and injection seams for the owner-internal Android provider.

  This namespace owns only the visible consent gate, foreground start/stop and closed injection
  of the transport, local inference, non-exportable signer, seal-key accessor and device facts.
  `sanka.bridge` and `sanka.provider` retain admission, consent-record, CID, signature, sealing
  and replay decisions."
  (:require [promesa.core :as p]
            [sanka.bridge :as bridge]))

(def ^:private config-keys
  #{:origins :bridge :transport :inference :signer :seal-key :device :foreground :consent-ui})
(def ^:private bridge-keys
  #{:poll-once :visible-consent :publish :pause :withdraw})
(def ^:private foreground-keys #{:start! :stop!})
(def ^:private consent-ui-keys #{:present! :dismiss!})
(def ^:private device-keys
  #{:facts :now-seconds :ledger-head :engine :timeout-ms})
(def ^:private choice-keys #{:ticket :source :decision})

(defn- refuse [code]
  (throw (ex-info (name code) {:code code})))

(defn- exact-map? [wanted value]
  (and (map? value) (= wanted (set (keys value)))))

(defn- require-functions! [value wanted code]
  (when-not (and (exact-map? wanted value)
                 (every? #(fn? (get value %)) wanted))
    (refuse code)))

(defn- configured-origin [origins value]
  (when-not (and (sequential? origins) (seq origins)
                 (every? #(and (string? %) (pos? (count %))) origins))
    (refuse :host/origins-invalid))
  (when-not (contains? (set origins) value)
    (refuse :host/origin-not-allowed))
  value)

(defn create
  "Create a host with closed, injected boundaries.  The returned map exposes no transport,
  inference, signer or seal-key function; callers can only drive the visible lifecycle."
  [config]
  (when-not (exact-map? config-keys config) (refuse :host/config-invalid))
  (let [{:keys [origins bridge transport inference signer seal-key device foreground consent-ui]} config]
    (when-not (and (sequential? origins) (seq origins)) (refuse :host/origins-invalid))
    (require-functions! bridge bridge-keys :host/bridge-invalid)
    (when-not (and (map? transport)
                   (every? #{:post! :subscribe! :cancel!} (keys transport))
                   (fn? (:post! transport)) (fn? (:subscribe! transport))
                   (or (nil? (:cancel! transport)) (fn? (:cancel! transport))))
      (refuse :host/transport-invalid))
    (when-not (and (exact-map? #{:infer} inference) (fn? (:infer inference)))
      (refuse :host/inference-invalid))
    (when-not (and (exact-map? #{:did :sign} signer)
                   (string? (:did signer)) (fn? (:sign signer)))
      (refuse :host/signer-invalid))
    (when-not (fn? seal-key) (refuse :host/seal-key-invalid))
    (require-functions! device device-keys :host/device-invalid)
    (require-functions! foreground foreground-keys :host/foreground-invalid)
    (require-functions! consent-ui consent-ui-keys :host/consent-ui-invalid)
    (let [bridge-transport {:post! (:post! transport) :subscribe! (:subscribe! transport)}
          state (atom {:phase :idle :offer-json nil :origin nil :consent nil
                       :person-chose false :ticket nil :seen (atom #{})})
          ticket-seq (atom 0)
          boundaries {:transport bridge-transport :inference inference :signer signer
                      :seal-private (seal-key)}
          stop! #(do
                   (when-let [cancel! (:cancel! transport)] (cancel!))
                   ((:stop! foreground)))
          poll-once! (fn []
                       (let [{:keys [phase person-chose offer-json origin consent seen]} @state]
                         (when (and (= phase :offered) person-chose)
                           ((:poll-once bridge)
                            {:origins origins}
                            boundaries
                            {:kind "provider.poll-once/1"
                             :offer-json offer-json
                             :offer-state "offered"
                             :person-chose true
                             :consent consent
                             :seen seen
                             :facts ((:facts device))
                             :now-seconds ((:now-seconds device))
                             :ledger-head ((:ledger-head device))
                             :engine ((:engine device))
                             :origin origin
                             :timeout-ms ((:timeout-ms device))}))))
          present! (fn [offer-json origin]
                     (configured-origin origins origin)
                     (let [consent ((:visible-consent bridge) {:origins origins} offer-json origin)
                           ticket (str (swap! ticket-seq inc))]
                       (reset! state {:phase :consent-required :offer-json offer-json :origin origin
                                      :consent consent :person-chose false :ticket ticket
                                      :seen (atom #{})})
                       ((:present! consent-ui) {:ticket ticket :consent consent})
                       {:phase :consent-required :consent consent :ticket ticket}))
          person-chose! (fn [choice]
                          (let [{:keys [phase ticket offer-json origin consent]} @state]
                            (when-not (and (= phase :consent-required)
                                           (exact-map? choice-keys choice)
                                           (= ticket (:ticket choice))
                                           (= :native-consent-activity (:source choice))
                                           (= :offer (:decision choice)))
                              (refuse :host/explicit-choice-required))
                            (let [transition ((:publish bridge) {:origins origins} offer-json origin
                                              {:state "draft" :person-chose true})]
                              (when-not (= "offered" (:state transition))
                                (refuse :host/publish-refused))
                              (swap! state assoc :phase :offered :person-chose true :ticket nil)
                              ((:start! foreground))
                              ((:dismiss! consent-ui))
                              {:phase :offered :origin origin :consent consent})))
          pause! (fn []
                   (let [current (:phase @state)]
                     (when (contains? #{:offered :paused} current)
                       (let [transition ((:pause bridge) {:state (name current)})]
                         (swap! state assoc :phase (keyword (:state transition))
                                :person-chose false :ticket nil)
                         (stop!)
                         {:phase (keyword (:state transition))}))))
          withdraw! (fn []
                      (let [current (:phase @state)]
                        (when (contains? #{:consent-required :offered :paused} current)
                          (let [transition ((:withdraw bridge)
                                            {:state (if (= :consent-required current)
                                                      "draft" (name current))})]
                          (swap! state assoc :phase (keyword (:state transition))
                                 :person-chose false :ticket nil)
                          (stop!)
                          {:phase (keyword (:state transition))}))))]
      {:present! present!
       :person-chose! person-chose!
       :poll-once! poll-once!
       :pause! pause!
       :withdraw! withdraw!
       :state (fn [] (dissoc @state :seen))})))

(defn bridge-adapters
  "Expose the exact narrow maps consumed by `sanka.bridge` for native host injection.

  The native provider-host is expected to pass the four `ProviderMailboxTransport` methods,
  the local inference method, and the injected signer and seal-key callbacks. This function
  builds the closed function maps the bridge already validates and adapts the provider's
  sealed reply map to the native port's `(origin topic body)` post shape. It performs no
  network, model, signer, consent, admission, CID, signature or sealing decision. Signer and
  seal-key callbacks stay injected and are not created here."
  [{:keys [post! subscribe! infer sign did seal-private]}]
  (when-not (and (fn? post!) (fn? subscribe!) (fn? infer)
                 (or (fn? sign) (map? sign)) (string? did) (some? seal-private))
    (refuse :host/adapter-invalid))
  (let [signer (if (map? sign) sign {:did did :sign sign})
        native-post! post!
        post! (fn [reply]
                (let [url (:url reply)
                      slash (.lastIndexOf url "/")]
                  (when-not (and (string? url) (pos? slash) (string? (:body reply)))
                    (refuse :host/reply-invalid))
                  (native-post! (subs url 0 slash) (subs url (inc slash)) (:body reply))))
        infer! (fn [request]
                 (let [input (get request (keyword "prompt"))
                       max-tokens (get request :max-tokens)
                       model (get request :model)
                       engine (get request :engine)
                       value (infer input max-tokens model engine)
                       checked (fn [result]
                                 (let [text (if (map? result) (:text result) (.-text result))
                                       tokens (if (map? result) (:outputTokens result)
                                                  (.-outputTokens result))
                                       started (if (map? result) (:startedAt result)
                                                   (.-startedAt result))
                                       finished (if (map? result) (:finishedAt result)
                                                    (.-finishedAt result))
                                       actual-engine (if (map? result) (:engine result)
                                                         (.-engine result))]
                                   (when-not (and (string? text)
                                                  (integer? tokens) (<= 0 tokens max-tokens)
                                                  (integer? started) (integer? finished)
                                                  (<= started finished)
                                                  (= engine "llama.cpp")
                                                  (= actual-engine "llama.cpp"))
                                     (refuse :host/inference-result))
                                   {:text text
                                    :measured {:prompt-tokens 0
                                               :completion-tokens tokens
                                               :started-at started
                                               :finished-at finished}}))]
                   (if (instance? js/Promise value) (p/then value checked)
                       (checked value))))]
    (when-not (and (string? (:did signer)) (fn? (:sign signer)))
      (refuse :host/adapter-invalid))
    {:transport {:post! post! :subscribe! subscribe!}
     :inference {:infer infer!}
     :signer signer
     :seal-private seal-private}))
