(ns tanaoroshi.control
  "The limits the owner set on 2026-12-10 for worktrees and for free space on the internal disks, as a theory-of-constraints
  controller (AWAI-4392). The owner raised the ideal free space to 300 GiB on 2026-12-18 (Bot item 1324); the 30 GiB floor stays. Pure: it reads measurements and says what comes first. It starts nothing and removes nothing.")

(def limits
  {:worktrees {:mean 20 :max 30}      ; all linked worktrees on all hosts together
   :freeGiB {:ideal 300 :mean 50 :min 30 :release 55}}) ; each internal disk; release keeps 50 from flapping

(defn worktree-level [n]
  (cond (nil? n) "unknown" (> n 30) "over" (>= n 20) "busy" :else "ok"))

(defn disk-level
  "free: GiB. before: this disk's level in the previous reading; a disk in cleanup leaves it only above the release value."
  [free before]
  (cond (nil? free) "unknown"
        (<= free 30) "urgent"
        (or (<= free 50) (and (< free 55) (or (= before "low") (= before "urgent")))) "low"
        (< free (:ideal (:freeGiB limits))) "watch"
        :else "ok"))

(def score {"urgent" 100 "low" 70 "over" 60 "unknown" 50 "busy" 40 "watch" 10 "ok" 0})

(def stages
  "From closest to done to furthest. A worktree's stage is what it needs next."
  ["remove" "merge" "finish-pr" "open-pr" "push" "commit" "held"])

(defn stage
  "w: the measured facts of one worktree. Unknown facts hold it. Shipped is merged, or pushed to GitHub on a branch with
  nothing left only here (owner 2026-12-18): the local copy may go while its PR stays open."
  [w]
  (cond (or (:hold w) (nil? (:dirty w)) (nil? (:unpushed w))) "held"
        (pos? (:dirty w)) "commit"
        (or (:merged w) (:shipped w)) "remove"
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

(def host-score {"urgent" 100 "busy" 60 "watch" 10})

(defn host-levels
  "How close this Mac is to the end of each resource, from one activity reading. The network has no known limit, so it is
  shown and never called the constraint. Load average is not used: it also counts threads that hold nobody up."
  [r]
  (let [free (:free (:cpu r)) pressure (:pressure (:memory r)) ms (:msPerOperation (:disk r)) e (:energy r) pct (:batteryPercent e)
        down? (or (:onBattery e) (neg? (or (:batteryMilliamps e) 0)))] ; a charger too weak for the load runs the battery down too
    {:cpu (cond (nil? free) "unknown" (< free 0.1) "urgent" (< free 0.3) "busy" :else "ok")
     :memory (cond (not (pos? pressure)) "unknown" (>= pressure 4) "urgent" (>= pressure 2) "busy" :else "ok") ; macOS's own pressure level
     :disk (cond (nil? ms) "unknown" (>= ms 50) "urgent" (>= ms 20) "busy" :else "ok") ; wait per operation
     :energy (cond (nil? e) "unknown"
                   (and down? (some? pct) (<= pct 20)) "urgent"
                   (or (:hot e) (and down? (some? pct) (<= pct 40))) "busy"
                   (and (some? pct) (<= pct 20)) "watch"
                   :else "ok")
     :network "unjudged"}))

(def host-measure {"cpu" "cores" "memory" "memoryBytes" "disk" "diskBytesPerSec" "energy" "energy" "network" "networkBytesPerSec"})

(defn host-plan
  "The resource that limits this Mac now, if any, and what uses the most of each. before: the constraint of the previous
  reading; only a constraint seen twice in a row is sustained."
  [r before]
  (let [levels (host-levels r)
        rank (fn [k] (get host-score (get levels k) 0))
        top (first (sort-by (fn [k] (- (rank k))) ["cpu" "memory" "disk" "energy"]))
        constraint (if (>= (rank top) 60) top nil)
        users (fn [k] (let [m (get host-measure k)]
                        (vec (take 5 (sort-by (fn [g] (- (get g m))) (filter (fn [g] (pos? (get g m))) (:groups r)))))))]
    {:levels levels :constraint constraint :sustained (and (some? constraint) (= constraint before))
     :users {:cpu (users "cpu") :memory (users "memory") :disk (users "disk") :network (users "network") :energy (users "energy")}}))
