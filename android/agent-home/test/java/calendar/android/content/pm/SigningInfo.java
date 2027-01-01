package android.content.pm;

public class SigningInfo {
    private final Signature signer;
    public SigningInfo(Signature signer) { this.signer = signer; }
    public boolean hasMultipleSigners() { return false; }
    public Signature[] getApkContentsSigners() { return new Signature[] {signer}; }
}
