package network.awai.home;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.Base64;

/** Exercises the same in-memory state machine and generated vocabulary as SessionBridge.
 * Standard input contains synthetic templates only. No production decision is issued.
 */
public final class PlannerHandoffCases {
    static int sent;
    private static void check(boolean ok) { if (!ok) throw new AssertionError("planner role boundary"); }
    public static void main(String[] args) throws Exception {
        PlannerHandoff role = new PlannerHandoff();
        String route="trusted-route", first=role.begin();
        Runnable deliver=()->sent++;
        check(role.status(first,route).equals("ask:0"));
        check(role.statusWithReviews(first,route).equals("ask:0:0:0"));
        PlannerHandoff.Review refused=role.propose(first,route);
        role.decline(refused);
        role.decline(refused);
        check(!role.approve(refused,route));
        check(role.statusWithReviews(first,route).equals("ask:0:0:1"));
        check(!role.approve(null,route));
        check(!role.approve(role.propose(first,route),"different"));
        PlannerHandoff.Review stale=role.propose(first,route);
        role.revoke(first);
        role.decline(stale);
        check(role.statusWithReviews(first,route).equals("revoked:0:0:1"));
        check(!role.approve(stale,route));
        PlannerHandoff.Review decision=role.propose(first,route);
        BufferedReader in=new BufferedReader(new InputStreamReader(System.in,StandardCharsets.UTF_8));
        String line; int n=0; String sample=null;
        while ((line=in.readLine())!=null) {
            String text=new String(Base64.getDecoder().decode(line),StandardCharsets.UTF_8);
            if (n==0) {
                sample=text;
                check(!role.dispatch(first,route,text,deliver));
                check(role.approve(decision,route));
                check(!role.approve(decision,route));
            }
            check(role.dispatch(first,route,text,deliver));
            check(!role.dispatch(first,route,text+" ",deliver));
            check(!role.dispatch(first,route,text.replace("依頼：","依頼：private"),deliver));
            check(!role.dispatch(first,route,text.replace("\n回答：","\n回答：\n"),deliver));
            check(!role.dispatch(first,route,"自由な質問",deliver));
            n++;
        }
        check(n==Integer.parseInt(args[0]) && n>0 && n==sent);
        // No time or call-count quota. Failed dispatches never count as handoffs.
        try {
            role.dispatch(first,route,sample,()->{throw new IllegalStateException("unavailable");});
            throw new AssertionError();
        } catch (IllegalStateException expected) {}
        check(role.status(first,route).equals("active:"+n));
        check(role.statusWithReviews(first,route).equals("active:"+n+":1:1"));
        check(!role.dispatch("other",route,sample,deliver));
        check(!role.dispatch(first,"updated-peer",sample,deliver));
        check(!role.dispatch(first,route,sample,deliver));
        check(role.status(first,route).equals("revoked:"+n));
        check(role.approve(role.propose(first,route),route));
        check(role.statusWithReviews(first,route).equals("active:"+n+":2:1"));
        role.routeLost();
        check(!role.dispatch(first,route,sample,deliver));
        PlannerHandoff.Review interrupted=role.propose(first,route);
        role.routeLost();
        check(!role.approve(interrupted,route));
        check(role.approve(role.propose(first,route),route));
        check(!role.dispatch(first,null,sample,deliver));
        check(role.approve(role.propose(first,route),route));
        role.revoke(first);
        check(!role.dispatch(first,route,sample,deliver));
        PlannerHandoff.Review abandoned=role.propose(first,route);
        String next=role.begin();
        role.decline(abandoned);
        check(role.statusWithReviews(first,route).isEmpty());
        check(role.statusWithReviews(next,route).equals("ask:0:0:0"));
        check(!role.approve(abandoned,route));
        check(!role.dispatch(next,route,sample,deliver));
        check(role.approve(role.propose(next,route),route));
        role.end(first);
        check(role.dispatch(next,route,sample,deliver));
        String restored=role.begin();
        check(!role.dispatch(next,route,sample,deliver));
        check(!role.dispatch(restored,route,sample,deliver));
        check(role.status(restored,route).equals("ask:0"));
        role.clear();
        check(role.status(restored,route).isEmpty() && sent==n+1);
        System.out.println("verified exact inputs="+n+"; out-of-scope deliveries=0");
    }
}
