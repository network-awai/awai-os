;; Host lifecycle and closed injection seams for the owner-internal provider.
;; usage (from dapps/sanka): nbb -cp src:host:test/host test/host/host_test.cljs
(ns host-test
  (:require [sanka.host :as host]))

(def failures (atom []))
(def checks (atom 0))
(defn- check [name want got]
  (swap! checks inc)
  (when-not (= want got)
    (swap! failures conj (str name ": want " (pr-str want) " got " (pr-str got)))))

(def origin "https://mailbox.awai.network")
(def consent {:origin origin :topic "11111111111111111111111111111111"})
(def offer-json "{\"kind\":\"awai.compute-offer/1\"}")

(defn- fixture []
  (let [calls (atom {:present 0 :dismiss 0 :start 0 :stop 0 :poll 0 :publish 0 :cancel 0})
        foreground {:start! (fn [] (swap! calls update :start inc))
                    :stop! (fn [] (swap! calls update :stop inc))}
        consent-ui {:present! (fn [_] (swap! calls update :present inc))
                    :dismiss! (fn [] (swap! calls update :dismiss inc))}
        bridge {:visible-consent (fn [_ _ _] consent)
                :publish (fn [_ _ _ _] (swap! calls update :publish inc)
                           {:state "offered"})
                :pause (fn [_] {:state "paused"})
                :withdraw (fn [_] {:state "withdrawn"})
                :poll-once (fn [_ _ request]
                             (swap! calls update :poll inc)
                             {:status 200 :request-kind (:kind request)})}
        transport {:post! (fn [_] 200) :subscribe! (fn [& _] nil)
                   :cancel! (fn [] (swap! calls update :cancel inc))}
        inference {:infer (fn [_] nil)}
        signer {:did "did:key:zNode" :sign (fn [_] (js/Uint8Array. 64))}
        device {:facts (fn [] {}) :now-seconds (fn [] 1800000000)
                :ledger-head (fn [] "b00000000000000000000000000000000000000000000000000000000000")
                :engine (fn [] {:name "llama.cpp"}) :timeout-ms (fn [] 5000)}
        seal-key (fn [] (js/Object.))
        instance (host/create {:origins [origin] :bridge bridge :transport transport
                               :inference inference :signer signer :seal-key seal-key
                               :device device :foreground foreground :consent-ui consent-ui})]
    {:host instance :calls calls}))

(let [{:keys [host calls]} (fixture)
      shown ((:present! host) offer-json origin)]
  (check "visible consent is shown before choice" 1 (:present @calls))
  (check "visible consent carries a one-use ticket" true (string? (:ticket shown)))
  (check "no foreground starts before person choice" 0 (:start @calls))
  (check "no bridge poll before person choice" 0 (do ((:poll-once! host)) (:poll @calls)))
  (let [ticket (:ticket shown)]
    (check "a file or model choice is refused" :host/explicit-choice-required
           (try ((:person-chose! host) {:ticket ticket :source :file :decision :offer})
                (catch :default e (:code (ex-data e)))))
    (check "a missing choice is refused" :host/explicit-choice-required
           (try ((:person-chose! host) {:ticket ticket :source :default :decision :offer})
                (catch :default e (:code (ex-data e)))))
    ((:person-chose! host) {:ticket ticket :source :native-consent-activity :decision :offer})
    (check "explicit native choice publishes through the bridge" 1 (:publish @calls))
    (check "explicit native choice starts foreground polling" 1 (:start @calls))
    (check "a consent ticket cannot be replayed" :host/explicit-choice-required
           (try ((:person-chose! host) {:ticket ticket :source :native-consent-activity
                                        :decision :offer})
                (catch :default e (:code (ex-data e)))))
    (check "one foreground poll makes one bridge call" 1 (do ((:poll-once! host)) (:poll @calls)))
    (check "a second foreground poll is a separate bridge call" 2 (do ((:poll-once! host)) (:poll @calls)))
    ((:pause! host))
    (check "pause stops foreground polling" 1 (:stop @calls))
    (check "pause cancels the active outbound pull" 1 (:cancel @calls))
    (check "paused host makes no bridge poll" 2 (do ((:poll-once! host)) (:poll @calls)))
    ((:withdraw! host))
    (check "withdraw keeps foreground stopped" 2 (:stop @calls))
    (check "withdraw cancels the active outbound pull" 2 (:cancel @calls))))

(let [{:keys [host calls]} (fixture)
      _ ((:present! host) offer-json origin)
      _ ((:person-chose! host) {:ticket (:ticket ((:state host))) :source :native-consent-activity
                                :decision :offer})]
  ((:withdraw! host))
  (check "withdraw stops foreground polling" 1 (:stop @calls))
  (check "withdraw cancels the active outbound pull" 1 (:cancel @calls))
  (check "withdrawn host refuses another poll" 0 (do ((:poll-once! host)) (:poll @calls)))
  (check "withdrawn host stops foreground again" 1 (:stop @calls)))

(let [{:keys [host calls]} (fixture)]
  (check "idle host has nothing to withdraw" nil ((:withdraw! host)))
  (check "idle withdraw opens no foreground control" 0 (:stop @calls)))

(check "host has no prompt or key evidence field" true
       (not-any? #(re-find #"prompt|output|seal-private|private-key" %)
                 (map name (keys ((fixture) :host)))))

(let [maps (host/bridge-adapters
            {:post! (fn [_ _ _] 200) :subscribe! (fn [& _] nil) :infer (fn [_] nil)
             :sign (fn [_] (js/Uint8Array. 64)) :did "did:key:zNode"
             :seal-private (js/Object.)})]
  (check "bridge adapter keeps transport closed" #{:post! :subscribe!}
         (set (keys (:transport maps))))
  (check "bridge adapter keeps inference closed" #{:infer}
         (set (keys (:inference maps))))
  (check "bridge adapter keeps signer closed" #{:did :sign}
         (set (keys (:signer maps)))))

(doseq [f @failures] (println "FAIL" f))
(println "host checks" @checks "failures" (count @failures))
(js/process.exit (if (seq @failures) 1 0))
