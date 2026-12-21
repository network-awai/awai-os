package network.awai.platform;

/** Pure JVM wire compatibility and readback checks. No Activity or device. */
public final class StoreSequenceCases {
    private static void check(boolean ok) {
        if (!ok) throw new AssertionError("unexpected sequence result");
    }
    public static void main(String[] goals) {
        int tested=0;
        for(int direction:new int[]{1,-1}) for(int count:new int[]{2,3,4,5,0}) {
            String goal=goals[tested++];
            for(int side=0;side<2;side++){
                StoreSequence s=StoreSequence.parse(goal);
                check(s!=null && s.count==count && s.direction==direction);
                int n=count==0?7:count;
                for(int i=1;i<=n;i++) {
                    int before=direction>0?(i-1)*30:(n+1-i)*30;
                    int[] p={before,before+direction*30,40};
                    check(s.record(i,p,i==n && count==0));
                    check(s.index()==i && s.complete()==(i==n));
                    check(!s.record(i,p,false));
                }
                check(!s.record(n+1,new int[]{n*30,n*30+30,40},false));
            }
        }
        check(tested==goals.length);
        for(String invalid:new String[]{null,"","scroll_down","edge","edge_up","batch_down_6","batch_down_1",
                "batch_down_02","batch_up_5 extra","batch_down_2\n","batch_left_3","edge_end_4"})
            check(StoreSequence.parse(invalid)==null);
        StoreSequence s=StoreSequence.parse("batch_down_3");
        for(int[] bad:new int[][]{null,{0,1},{0,0,40},{30,0,40},{0,31,40},{-1,1,40},{0,1,32769}})
            check(!s.record(1,bad,false));
        check(!s.record(2,new int[]{0,30,40},false));
        check(s.record(1,new int[]{0,30,40},false));
        check(!s.record(2,new int[]{29,59,40},false));
        check(!s.record(2,new int[]{30,60,41},false));
        check(!StoreSequence.parse("edge_start").record(1,new int[]{30,1,40},true));
        check(StoreSequence.parse("edge_start").record(1,new int[]{0,0,40},true));
        check(StoreSequence.parse("edge_end").record(1,new int[]{60,60,40},true));
        System.out.println("Store sequence wire goals verified: "+tested);
    }
}
