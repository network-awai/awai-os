// Awai ontology client runtime (codex:awaios-polyglot-osdk): plain Java 8, no dependency beyond the JDK / Android
// framework, used by the classes polyglot/generate.mts emits under network.awai.osdk.<ontology>. Hand-written.
package network.awai.osdk.runtime;

import java.io.BufferedReader;
import java.io.BufferedWriter;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

/**
 * {@link MemoryBackend} persisted as {@code DIR/actions.jsonl} ({@code {action, at, mirror, params, seq}}), folded lazily
 * on first access to match the Python runtime's {@code JournalBackend}. Uses {@code java.io} only for Android compat.
 */
public class JournalBackend extends MemoryBackend {
    private static final DateTimeFormatter ISO_MILLIS =
            DateTimeFormatter.ofPattern("uuuu-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC);

    private final File file;
    private final String mirror;
    private long seq;
    private final List<Map<String, Object>> pending = new ArrayList<>();

    public JournalBackend(File directory) { this(directory, "local:journal"); }

    @SuppressWarnings("unchecked")
    public JournalBackend(File directory, String mirror) {
        if (directory == null) throw new OsdkException("INVALID_ARGUMENT", "journal directory must not be null");
        if (!directory.exists() && !directory.mkdirs() && !directory.isDirectory())
            throw new OsdkException("IO_ERROR", "could not create journal directory " + directory);
        this.file = new File(directory, "actions.jsonl");
        this.mirror = mirror == null || mirror.isEmpty() ? "local:journal" : mirror;
        if (this.file.exists()) {
            try (BufferedReader reader = new BufferedReader(
                    new InputStreamReader(new FileInputStream(this.file), StandardCharsets.UTF_8))) {
                for (String line; (line = reader.readLine()) != null; ) {
                    if (line.trim().isEmpty()) continue;
                    Object parsed = Json.parse(line);
                    if (!(parsed instanceof Map)) throw new OsdkException("INVALID_JSON", "journal line is not an object");
                    pending.add((Map<String, Object>) parsed);
                }
            } catch (IOException err) {
                throw new OsdkException("IO_ERROR", "failed to read journal " + this.file);
            }
            this.seq = pending.size();
        }
    }

    public File file() { return file; }

    @SuppressWarnings("unchecked")
    @Override protected void prepareRead(OntologyClient client) {
        if (pending.isEmpty()) return;
        List<Map<String, Object>> batch = new ArrayList<>(pending);
        pending.clear();
        for (Map<String, Object> line : batch) {
            String actionName = line.get("action") instanceof String ? (String) line.get("action") : "";
            ActionTypeSpec spec = client.actionTypes().get(actionName);
            if (spec == null)
                throw new OsdkException("UNKNOWN_ACTION", "journal line " + line.get("seq") + ": " + actionName);
            Map<String, Object> params = line.get("params") instanceof Map
                    ? (Map<String, Object>) line.get("params") : new TreeMap<String, Object>();
            applyRules(spec, params);
        }
    }

    @Override protected void recordAction(ActionTypeSpec action, Map<String, Object> params) {
        seq++;
        Map<String, Object> line = new TreeMap<>();
        line.put("action", action.apiName);
        line.put("at", ISO_MILLIS.format(Instant.now()));
        line.put("mirror", mirror);
        line.put("params", new TreeMap<>(params));
        line.put("seq", Long.valueOf(seq));
        try (BufferedWriter writer = new BufferedWriter(
                new OutputStreamWriter(new FileOutputStream(file, true), StandardCharsets.UTF_8))) {
            writer.write(Json.write(line));
            writer.write('\n');
        } catch (IOException err) {
            throw new OsdkException("IO_ERROR", "failed to append journal " + file);
        }
    }
}
