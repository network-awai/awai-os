package network.awai.home;

import java.util.UUID;

/**
 * In-memory scope of the foreground Home document. The binding only correlates
 * the selected conversation. It is never sufficient to authorize a handoff.
 * Native UI is the only caller of approve(). All transitions are serialized.
 */
final class PlannerHandoff {
    private String binding, approvedRoute;
    private int sent;
    private int approved, declined;
    private long revision;
    private String mode="ask";

    static final class Review {
        private final String route, binding;
        private final long revision;
        private Review(String route,String binding,long revision) {
            this.route=route;
            this.binding=binding;
            this.revision=revision;
        }
    }

    synchronized String begin() {
        revision++;
        approvedRoute=null;
        sent=0;
        approved=declined=0;
        mode="ask";
        binding=UUID.randomUUID().toString();
        return binding;
    }
    synchronized boolean current(String id) {
        return binding!=null && binding.equals(id);
    }
    synchronized void end(String id) {
        if (!current(id)) return;
        revision++;
        binding=null;
        approvedRoute=null;
        sent=0;
        approved=declined=0;
        mode="ask";
    }
    synchronized void clear() { end(binding); }
    synchronized void routeLost() {
        // Invalidate a pending native review too, even if the same peers return.
        if (approvedRoute!=null) revoke(binding);
        else revision++;
    }
    synchronized void revoke(String id) {
        if (!current(id)) return;
        revision++;
        approvedRoute=null;
        mode="revoked";
    }
    synchronized Review propose(String id,String route) {
        if (!current(id) || route==null || route.isEmpty() || approvedRoute!=null) return null;
        return new Review(route,id,++revision);
    }
    private boolean pending(Review proposal) {
        return proposal!=null && proposal.revision==revision && current(proposal.binding);
    }
    // Count only explicit, current dialog choices. Dismissing the dialog,
    // losing the route and revoking a role are not negative button clicks.
    synchronized void decline(Review proposal) {
        if (!pending(proposal)) return;
        revision++;
        declined++;
    }
    synchronized boolean approve(Review proposal,String route) {
        if (!pending(proposal) || !proposal.route.equals(route)) return false;
        revision++;
        approved++;
        approvedRoute=route;
        mode="active";
        return true;
    }
    private boolean active(String id,String route) {
        if (!current(id) || approvedRoute==null) return false;
        if (approvedRoute.equals(route)) return true;
        revoke(id);
        return false;
    }
    synchronized String status(String id,String route) {
        if (!current(id)) return "";
        active(id,route);
        return mode+":"+sent;
    }
    synchronized String statusWithReviews(String id,String route) {
        String state=status(id,route);
        return state.isEmpty() ? "" : state+":"+approved+":"+declined;
    }
    // No denial fallback to another recipient. If the caller is still current,
    // out-of-scope text can only take the regular fresh review path.
    synchronized boolean dispatch(String id,String route,String input,Runnable handoff) {
        if (!active(id,route) || !FixedPlannerInputs.contains(input)) return false;
        handoff.run();
        sent++;
        return true;
    }
}
