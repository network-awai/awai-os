package network.awai.hataraku.core;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.util.Map;

/**
 * The one file that says what the owner agreed to and how far each job is. A change is on the disk before anything follows
 * from it: it is written beside the old file, flushed, and takes its place in one step. After a power cut the file is
 * therefore the old one or the new one, never half of each.
 */
public final class Store {
    private final File file;
    private volatile Map<String, Object> state;

    public Store(File file) throws IOException {
        this.file = file;
        state = file.exists() ? Json.object(new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8)) : Json.of("schema", "awai.agent-server.state.v1");
    }
    /** The state as of the last change that reached the disk. It does not wait for one that is being written. */
    public Map<String, Object> read() { return Json.object(Json.canonical(state)); }

    public interface Change { void on(Map<String, Object> state); }
    /** Throws, and changes nothing, when the disk does not take it. */
    public synchronized void write(Change c) throws IOException {
        Map<String, Object> next = read();
        c.on(next);
        File tmp = new File(file.getPath() + ".new");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(Crypto.utf8(Json.canonical(next)));
            out.flush();
            out.getFD().sync();
        }
        Files.move(tmp.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        // The new name itself must survive the power cut too.
        try (java.nio.channels.FileChannel d = java.nio.channels.FileChannel.open(file.getAbsoluteFile().getParentFile().toPath(), java.nio.file.StandardOpenOption.READ)) { d.force(true); }
        catch (IOException notOnThisSystem) { /* some systems cannot flush a directory */ }
        state = next;
    }
}
