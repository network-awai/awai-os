package network.awai.platform;

/** Wire vocabulary for one foreground Store review. No general-purpose command or URI. */
public final class StoreSequence {
    public final int direction, count;
    private boolean closed;
    private int index, last, viewport;
    private StoreSequence(int direction,int count) {
        this.direction=direction;
        this.count=count;
    }
    public static StoreSequence parse(String goal) {
        if ("edge_start".equals(goal)) return new StoreSequence(-1,0);
        if ("edge_end".equals(goal)) return new StoreSequence(1,0);
        if (goal==null || !goal.matches("batch_(down|up)_[2-5]")) return null;
        return new StoreSequence(goal.startsWith("batch_down_")?1:-1,goal.charAt(goal.length()-1)-'0');
    }
    public boolean edge() { return count==0; }
    public int index() { return index; }
    public boolean complete() { return closed; }

    // Validate the rendered result independently on both sides of the launch channel.
    public boolean record(int next,int[] position,boolean atEdge) {
        if (closed || next!=index+1 || position==null || position.length!=3) return false;
        int before=position[0],after=position[1],height=position[2];
        if (before<0 || after<0 || height<=0 || height>32768 ||
            (index>0 && (last!=before || viewport!=height))) return false;
        int delta=direction*(after-before);
        if (delta<0 || delta>height*3/4 || (delta==0 && !(edge() && atEdge && index==0))
            || (edge() && direction<0 && atEdge && after!=0)) return false;
        index=next;
        last=after;
        viewport=height;
        closed=edge()?atEdge:index==count;
        return true;
    }
}
