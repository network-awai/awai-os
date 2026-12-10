(ns tanaoroshi.domain
  "Provenance rules of Tanaoroshi (AWAI-4392), shared by the operations and the screen. Pure. A grade says how strong the
  evidence is, never how sure we feel. The collector applies the same order; test/domain.test.mts checks both on one fixture.")

(def recorded 4) (def traced 3) (def inherited 2) (def inferred 1) (def unknown 0)

(def labels
  {"4" "記録あり" "3" "関連の記録" "2" "親から判明" "1" "名前から推定" "0" "不明"})

(def meanings
  {"4" "このファイルそのものを名指しする記録がある（package、git、build、モデルの台帳）"
   "3" "log や作業の記録にこの path が出てくる。作った証明ではない"
   "2" "上のフォルダーの記録から、どこの一部かわかる"
   "1" "フォルダー名やファイル名の決まりだけが手がかり"
   "0" "根拠がまだ見つからない"})

(defn label [grade] (get labels (str grade)))
(defn meaning [grade] (get meanings (str grade)))

(defn down
  "What a directory's evidence gives to the things inside it."
  [grade]
  (if (>= grade traced) inherited grade))

(defn effective
  "own: the entry's best grade. ancestors: the best inheritable grade of each ancestor, nearest first."
  [own ancestors]
  (reduce max (or own unknown) (map down ancestors)))

(defn coverage
  "rows: [[grade entries bytes] ...]. known = anything but unknown. evidenced = more than a name."
  [rows]
  (let [total (reduce + 0 (map (fn [r] (nth r 2)) rows))
        over (fn [g] (reduce + 0 (map (fn [r] (nth r 2)) (filter (fn [r] (>= (nth r 0) g)) rows))))
        part (fn [g] (if (pos? total) (/ (over g) total) nil))]
    {:bytes total
         :entries (reduce + 0 (map (fn [r] (nth r 1)) rows))
         :known (part inferred)
         :evidenced (part inherited)
         :recorded (part recorded)}))

(defn size
  "Bytes as people read them, in powers of 1024."
  [n]
  (loop [v n units ["B" "KB" "MB" "GB" "TB"]]
    (if (and (>= v 1024) (seq (rest units)))
      (recur (/ v 1024) (rest units))
      (str (.toFixed v (if (or (= "B" (first units)) (>= v 100)) 0 1)) " " (first units)))))

(defn percent
  "Never rounds up to 100 or down to 0 when it is neither."
  [x]
  (cond (nil? x) "—"
        (and (< x 1) (> x 0.999)) "99.9%"
        (and (> x 0) (< x 0.001)) "0.1% 未満"
        :else (str (.toFixed (* 100 x) (if (= x 1) 0 1)) "%")))
