(ns shell.setup-check
  (:require [reagent.core :as r]
            ["react-dom/server" :refer [renderToStaticMarkup]]
            [shell.setup :refer [qr-code initial-step setup]]
            [shell.bot-chat :as bot-chat]
            [shell.agent-workspace :as workspace]
            [shell.mail-progress :as mail]
            ["../mail-aliases.js" :refer [validateAliases]]
            ["../runtime.js" :refer [createBroker osOperations]]
            ["../screen-tools.js" :refer [beginSensitiveSurface]]
            ["../vendor-runtime.gen.js" :refer [createClientConsentHost]]
            [shell.fleet-circles :as circles]))

(defn- check-consent-startup []
  (let [dialogs (atom [])
        attributes (atom {})
        doc #js {:body #js {:append #(swap! dialogs conj @attributes)}
                 :createElement (fn [_]
                                  #js {:append (fn [& _])
                                       :addEventListener (fn [& _])
                                       :setAttribute #(swap! attributes assoc %1 %2)})}]
    (aset js/globalThis "document" doc)
    (try
      ;; Same eager broker construction used by the app before rendering.
      (createBroker "index.html" (osOperations "https://relay.awai.network" "" ""))
      (createClientConsentHost #js {:locale "en"})
      (let [[ja en] @dialogs]
        (when-not (and (= "ja" (get ja "lang"))
                       (= "en" (get en "lang"))
                       (= "外部への送信の確認" (get ja "aria-label"))
                       (= "Confirm sending" (get en "aria-label")))
          (throw (js/Error. "optimized-consent-startup-locales"))))
      (finally (js-delete js/globalThis "document")))))

(defn- check-optimized-screen-ipc []
  (let [calls (atom [])]
    (aset js/globalThis "__TAURI_INTERNALS__"
          #js {:invoke (fn [command args]
                         (swap! calls conj [command args])
                         (js/Promise.resolve #js {:schema "awai.screen-tools.result.v1" :state "idle"}))})
    (let [surface (beginSensitiveSurface)]
      (-> (.-ready surface)
          (.then #(.release surface))
          (.then
           (fn []
             (let [[[register-command register] [enter-command enter] [leave-command leave]] @calls
                   document-id (aget register "documentId")
                   token (aget enter "token")]
               (when-not (and (= 3 (count @calls))
                              (= "awai_screen_tools" register-command enter-command leave-command)
                              (= ["sensitive-document" "sensitive-enter" "sensitive-leave"]
                                 (mapv #(aget % "action") [register enter leave]))
                              (string? document-id)
                              (= document-id (aget enter "documentId") (aget leave "documentId"))
                              (string? token)
                              (= token (aget leave "token")))
                 (throw (js/Error. "optimized-screen-tools-ipc-contract"))))
             (js/console.log "PASS: optimized Android capture bridge preserves native IPC keys")))
          (.finally #(js-delete js/globalThis "__TAURI_INTERNALS__"))))))

;; Exercise the actual component and npm import after advanced compilation.
;; No relay, account, signature or network operation is needed to render a QR.
(defn main []
  (check-consent-startup)
  (js/console.log "PASS: optimized startup constructs the consent host in both locales")
  (doseq [[android returning account expected] [[true false nil "signin"] [true true nil "signin"] [false false nil "hello"] [false true nil "signin"] [true false #js {} "trust"]]]
    (when-not (= expected (initial-step android returning account))
      (throw (js/Error. "android-setup-entry-must-preserve-identity-gate"))))
  (js/console.log "PASS: Android skips OS onboarding and preserves account authentication")
  (let [nav js/navigator
        original-agent (js/Object.getOwnPropertyDescriptor nav "userAgent")]
    (aset js/globalThis "window" #js {:__TAURI_INTERNALS__ #js {}})
    (js/Object.defineProperty nav "userAgent" #js {:value "Android" :configurable true})
    (try
      (let [html (renderToStaticMarkup
                  (r/as-element [:f> setup nil nil "did:example:fixture" nil true nil 0 nil]))]
        (when-not (and (.includes html "data-step=\"signin\"")
                       (not (.includes html "local-start"))
                       (not (.includes html "link-start")))
          (throw (js/Error. "android-sign-in-mounted-before-native-ack"))))
      (finally
        (js-delete js/globalThis "window")
        (if original-agent
          (js/Object.defineProperty nav "userAgent" original-agent)
          (js-delete nav "userAgent")))))
  (js/console.log "PASS: Android sign-in cannot render credential actions before the native acknowledgement")
  (doseq [[locale expected] [["ja" "メールを管理"] ["en" "Manage mail"]]]
   (let [html (renderToStaticMarkup (r/as-element [:f> mail/manager "profile:fixture" locale]))]
    (when-not (.includes html expected) (throw (js/Error. "mail-manager-render-failed")))))
  (let [value (js/JSON.parse "{\"schema\":\"itonami.mail-alias-result.v1\",\"botId\":\"profile:fixture\",\"principalId\":\"10000000-0000-4000-8000-000000000000\",\"did\":\"did:key:z6MkrJVnaZkeFzdQyT6c4k7YVQBgYzG5wJE9G4o5eFssEUYh\",\"epoch\":0,\"routing\":\"not-provisioned\",\"basis\":null,\"store\":{\"owner\":\"itonami-agent\",\"readback\":true,\"engine\":\"kotobase-peer\",\"backend\":\"awai-fs-otehon-pack\",\"headCid\":null},\"aliases\":[]}")]
   (validateAliases value "profile:fixture"))
  (doseq [locale ["ja" "en"]]
   (let [html (renderToStaticMarkup (r/as-element [:f> workspace/panel (mapv (fn [i] {:id (str "profile:sample-" i) :name (str "sample-" i) :repository "org/app" :configured true :state "waiting" :jobs [{:configured true :state "waiting" :sourceObservedAt (.toISOString (js/Date.))}]}) (range 21)) nil "catalog" false (js/Date.now) locale]))]
    (when-not (and (.includes html "sample") (.includes html "agent-picker-row") (.includes html (if (= locale "en") "Show more" "もっと見る"))) (throw (js/Error. "agent-picker-render-failed")))))
  (doseq [[locale expected] [["ja" "履歴を取得"] ["en" "Load history"]]]
    (let [html (renderToStaticMarkup (r/as-element [:f> bot-chat/panel {:id "profile:sample" :name "sample"} locale]))]
      (when-not (and (.includes html expected) (.includes html "<textarea") (.includes html "disabled"))
        (throw (js/Error. "agent-conversation-render-failed")))))
  (doseq [locale ["ja" "en"]]
   (let [bots [{:id "profile:codinator" :name "codinator" :repository "cloud-itonami/ao-bot-fleet" :configured false :state "held"}
               {:id "profile:cron-health" :name "cron-health" :repository "cloud-itonami/ao-bot-fleet" :configured false :state "held"}]
         peer {:cycles [{:cycleKey "fixture" :state "completed" :observedAt "2026-11-13T12:00:00Z" :goal "Fixture collaboration" :completedTurns 4 :maxTurns 4 :issueId "AWAI-2862"
                        :participants ["profile:codinator" "profile:cron-health"]
                        :turns (mapv (fn [i] {:turn i :speaker (if (even? i) "profile:codinator" "profile:cron-health") :state "completed"}) (range 4))}]}
         html (renderToStaticMarkup (r/as-element [:f> circles/panel bots false 0 "" (fn [_]) (fn [_]) locale nil peer]))]
    (when-not (and (.includes html "Fixture collaboration") (.includes html "構成監視") (.includes html "cron・復旧監督") (.includes html "I-15") (.includes html "AWAI-2862") (not (.includes html "<animate")))
     (throw (js/Error. "mission-peer-advanced-render-failed")))))
  (let [url "https://awai.network/link/#local-qr-regression"
        html (renderToStaticMarkup (r/as-element [:f> qr-code url]))]
    (when-not (and (.includes html "<svg")
                   (.includes html "<path")
                   (.includes html "h1v1h-1z")
                   (.includes html url))
      (throw (js/Error. "phone-link-qr-render-failed")))
    (js/console.log "PASS: phone sign-in QR renders after advanced compilation without a relay or identity"))
  (let [bots [{:id "a" :name "a" :repository "current/app" :circleIds ["repo:original/app"] :state "waiting" :configured true}
              {:id "b" :name "b" :repository "current/app" :circleIds ["repo:original/app"] :state "held" :configured false}]
        html (renderToStaticMarkup (r/as-element [:f> circles/panel bots false 0 "" (fn [_]) (fn [_])]))]
    (when-not (and (.includes html "2 Bot · 0 Circle")
                   (.includes html "配置確認")
                   (.includes html "Agentの活動")
                   (not (.includes html "<animate"))
                   (.includes html "定期待機 1")
                   (.includes html "未有効 1"))
      (throw (js/Error. "circle-advanced-interop-render-failed")))
    (js/console.log "PASS: Circle totals, catalog identity and state ring render after advanced compilation")
    (let [english (renderToStaticMarkup (r/as-element [:f> circles/panel bots false 0 "" (fn [_]) (fn [_]) "en"]))]
      (when-not (and (.includes english "2 bots · 0 circles") (.includes english "Agent activity") (.includes english "Responsibilities"))
        (throw (js/Error. "localized-circle-advanced-render-failed")))
      (js/console.log "PASS: English copy and named counts survive advanced compilation")))
  (check-optimized-screen-ipc))
