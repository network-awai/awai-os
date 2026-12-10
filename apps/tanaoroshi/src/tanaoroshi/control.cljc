(ns tanaoroshi.control
  "The limits the owner set on 2026-12-10 for worktrees and for free space on the internal disks, as a theory-of-constraints
  controller (AWAI-4392). Pure: it reads measurements and says what comes first. It starts nothing and removes nothing.")

(def limits
  {:worktrees {:mean 20 :max 30}      ; all linked worktrees on all hosts together
   :freeGiB {:ideal 100 :mean 50 :min 30 :release 55}}) ; each internal disk; release keeps 50 from flapping

(defn worktree-level [n]
  (cond (nil? n) "unknown" (> n 30) "over" (>= n 20) "busy" :else "ok"))

(defn disk-level
  "free: GiB. before: this disk's level in the previous reading; a disk in cleanup leaves it only above the release value."
  [free before]
  (cond (nil? free) "unknown"
        (<= free 30) "urgent"
        (or (<= free 50) (and (< free 55) (or (= before "low") (= before "urgent")))) "low"
        (< free 100) "watch"
        :else "ok"))

(def score {"urgent" 100 "low" 70 "over" 60 "unknown" 50 "busy" 40 "watch" 10 "ok" 0})

(def stages
  "From closest to done to furthest. A worktree's stage is what it needs next."
  ["remove" "merge" "finish-pr" "open-pr" "push" "commit" "held"])

(defn stage
  "w: the measured facts of one worktree. Unknown facts hold it."
  [w]
  (cond (or (:hold w) (nil? (:dirty w)) (nil? (:unpushed w))) "held"
        (pos? (:dirty w)) "commit"
        (:merged w) "remove"
        (= (:pr w) "ready") "merge"
        (some? (:pr w)) "finish-pr"
        (pos? (:unpushed w)) "push"
        :else "open-pr"))

(defn plan
  "reading: {:worktrees n, :disks [{:id :freeGiB :before}], :queue [{:path :stage :gib :idleHours}]}"
  [reading]
  (let [n (:worktrees reading)
        wl (worktree-level n)
        disks (map (fn [d] (let [l (disk-level (:freeGiB d) (:before d))] {:id (:id d) :freeGiB (:freeGiB d) :level l :score (get score l)})) (:disks reading))
        wt {:id "worktrees" :count n :level wl :score (get score wl)}
        ranked (sort-by (fn [c] (- (:score c))) (concat disks [wt]))
        top (first ranked)
        cleanup? (some (fn [d] (or (= "low" (:level d)) (= "urgent" (:level d)))) disks)
        urgent? (some (fn [d] (= "urgent" (:level d))) disks)
        finish? (or (= wl "busy") (= wl "over"))
        order (fn [q] (let [s (.indexOf stages (:stage q))] (+ (* 10000 s) (if cleanup? (- 0 (or (:gib q) 0)) (- 0 (/ (or (:idleHours q) 0) 100))))))
        queue (vec (sort-by order (filter (fn [q] (not= "held" (:stage q))) (:queue reading))))]
    {:levels {:worktrees wt :disks (vec disks)}
     :constraint (if (pos? (:score top)) (:id top) nil)
     :priorities (vec (concat (if urgent? ["disk-cleanup-now"] [])
                              (if (and cleanup? (not urgent?)) ["disk-cleanup"] [])
                              (if finish? ["worktree-finish"] [])
                              ["normal"]))
     ;; Subordinate: other work yields to the constraint.
     :admit {:newWorktree (not= wl "over") :heavyBuild (not urgent?)}
     :queue queue
     :held (count (filter (fn [q] (= "held" (:stage q))) (:queue reading)))
     ;; How far the count can fall if every listed item is finished, and what only the owner can move.
     :reachable (if (nil? n) nil (- n (count queue)))}))
