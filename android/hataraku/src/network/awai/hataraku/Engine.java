package network.awai.hataraku;

import android.net.LocalSocket;
import android.net.LocalSocketAddress;
import android.os.SystemClock;
import android.util.Log;
import java.io.BufferedReader;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import network.awai.hataraku.core.Chat;
import network.awai.hataraku.core.Cpu;
import network.awai.hataraku.core.Json;
import network.awai.hataraku.core.Model;

/**
 * One model process: `llama-server` behind a socket file that only this app can open. The owner's own use and the jobs of
 * others have one each, so neither ever sees the other's text. A process counts as ready only after it answered a question
 * right. One that ends is started again.
 */
final class Engine implements Chat.Engine, AutoCloseable {
    private static final String TAG = "hataraku";
    private static final int STOP = 19, CONT = 18, KILL = 9, START_SEC = 240;
    private static final Pattern CPU_LIBRARY = Pattern.compile("loaded CPU backend from \\S*/(libggml-cpu[\\w-]*\\.so)$"), LAYERS = Pattern.compile("offloaded (\\d+)/\\d+ layers to GPU"), PID = Pattern.compile("pid=(\\d+)");
    private static final Map<String, Object> QUESTION = Json.of("messages", List.of(Json.of("role", "user", "content", "What is 2+2? Answer with the number only.")), "temperature", 0L, "chat_template_kwargs", Json.of("enable_thinking", false));

    /** Remembers for this version of the app and of the system that the GPU gave no right answer. */
    interface GpuNote { boolean bad(); void setBad(); }

    final String name;
    final Model.Found model;
    private final File program, socket;
    private final int context, threads;
    private final GpuNote gpu;
    private volatile Process process;
    private volatile boolean closed, ready, held;
    /** For the screen and the measurements. `readySince` counts from the start of the system. */
    volatile long readySince = -1;
    volatile int gpuLayers;
    /** How often it ended or gave no answer since the last right one. */
    volatile int failed;
    /** It gave no right answer, with the GPU or without. Set once until the next right one; the file is then read in full again. */
    volatile boolean doubt;
    private boolean doubted;
    /** Neither of the two CPU libraries runs on this CPU. */
    volatile boolean wrongCpu;
    private volatile String lastWords;

    Engine(String name, Model.Found model, File libraries, File folder, int context, int threads, GpuNote gpu) {
        this.name = name; this.model = model; this.context = context; this.threads = threads; this.gpu = gpu;
        program = new File(libraries, "libawai_llama_server.so");
        socket = new File(folder, name + ".sock");
        Thread t = new Thread(this::keep, "engine-" + name);
        t.setDaemon(true);
        t.start();
    }
    boolean ready() { return ready && !closed; }
    boolean closed() { return closed; }

    private void keep() {
        for (long rest = 1000; !closed; rest = Math.min(rest * 2, 60_000)) {
            boolean withGpu = !gpu.bad(), good = false;
            try {
                good = begin(withGpu);
                // Only when the CPU does what the GPU did not, it is the GPU's fault and not the model's.
                if (!good && withGpu && !closed) { Log.w(TAG, name + ": no right answer with the GPU: " + lastWords); end(); good = begin(false); if (good) gpu.setBad(); }
                if (good) { ready = true; failed = 0; doubted = wrongCpu = false; process.waitFor(); rest = 1000; }
                else if (!wrongCpu && !doubted && !closed) { doubted = doubt = true; }
            } catch (IOException e) { Log.w(TAG, name + ": the engine did not start"); }
            catch (InterruptedException e) { return; }
            finally { ready = false; end(); }
            if (!closed) { failed++; Log.w(TAG, name + ": the engine ended; again in " + rest + " ms"); SystemClock.sleep(rest); }
        }
    }
    private boolean begin(boolean withGpu) throws IOException, InterruptedException {
        while (held && !closed) SystemClock.sleep(200);
        socket.delete();
        gpuLayers = 0;
        lastWords = null;
        // Android marks the libraries of an app as programs when it installs the app, but not those of an app that is part of the image. Its loader starts both.
        List<String> c = new ArrayList<>(program.canExecute() ? List.of() : List.of("/system/bin/linker64"));
        c.addAll(List.of(program.getPath(), "-m", model.file().getPath(), "--alias", model.id(), "--host", socket.getPath(), "--parallel", "1", "--cache-ram", "0", "--no-slots", "--no-ui", "--offline", "--jinja", "-lv", "4", "-c", "" + context, "-t", "" + threads));
        // Without "-lv 4" it says neither which CPU library it took nor how many layers went to the GPU. It writes questions and answers from 5 on only.
        // The engine forgets a text only when it may also write one to a folder. Nothing in this app asks it to write.
        c.addAll(List.of("--slot-save-path", socket.getParent()));
        if (!withGpu) c.addAll(List.of("--device", "none"));
        ProcessBuilder b = new ProcessBuilder(c).directory(program.getParentFile()).redirectErrorStream(true);
        b.environment().put("LD_LIBRARY_PATH", program.getParent());
        Process p;
        synchronized (this) { if (closed) return false; p = process = b.start(); }
        p.getOutputStream().close();
        Thread log = new Thread(() -> listen(p), "engine-log-" + name);
        log.setDaemon(true);
        log.start();
        for (int waited = 0; !closed && p.isAlive() && waited < START_SEC * 5; SystemClock.sleep(200)) {
            if (held) continue;
            waited++;
            if (Chat.ready(this)) return answers(withGpu);
        }
        return false;
    }
    /** Empty when it cannot be read: a sentence for the log must not end the reader of the engine's words. */
    private static String cpuinfo() { try { return Files.readString(Path.of("/proc/cpuinfo")); } catch (IOException | RuntimeException e) { return ""; } }
    /** What the engine writes is not kept. Until it answers, its last line says why it does not; no question has reached it by then. */
    private void listen(Process p) {
        try (BufferedReader r = new BufferedReader(new InputStreamReader(p.getInputStream()))) {
            for (String l; (l = r.readLine()) != null; ) {
                if (!ready) lastWords = l;
                Matcher layers = LAYERS.matcher(l), cpu = CPU_LIBRARY.matcher(l);
                if (layers.find()) gpuLayers = Integer.parseInt(layers.group(1));
                if (ready) continue;
                if (cpu.find()) Log.i(TAG, name + ": " + Cpu.says(cpu.group(1), cpuinfo()));
                // It looked at both libraries, and the CPU lacks something that each of them needs.
                if (l.endsWith("no CPU backend found")) wrongCpu = true;
            }
        } catch (IOException e) { /* the process ended */ }
    }
    private boolean answers(boolean withGpu) {
        try {
            Chat.Answer a = Chat.ask(this, Chat.request(QUESTION, 24, false));
            boolean right = a.status() == 200 && a.text() != null && a.text().contains("4");
            if (right && readySince < 0) readySince = SystemClock.elapsedRealtime();
            Log.i(TAG, name + ": " + (right ? "answered" : "gave a wrong answer") + " " + SystemClock.elapsedRealtime() + " ms after the system started; " + gpuLayers + " layers on the GPU" + (withGpu ? "" : " (off)"));
            return right;
        } catch (IOException | RuntimeException e) { return false; }
    }
    private synchronized void end() {
        Process p = process;
        process = null;
        if (p == null) return;
        // On Android destroyForcibly only asks (SIGTERM). In the middle of a job the engine took more than five seconds over it, and one that stands still does not hear it.
        if (!signal(p, KILL)) p.destroyForcibly();
        try { p.waitFor(5, TimeUnit.SECONDS); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
        socket.delete();
    }

    /** Lets the processor go while the owner asks something. The work goes on afterwards where it was. */
    synchronized void hold(boolean yes) {
        held = yes;
        if (process != null) signal(process, yes ? STOP : CONT);
    }
    private static boolean signal(Process p, int number) {
        // Process.pid() is in the SDK but not in every system this app runs on. The number stands in the text everywhere.
        Matcher m = PID.matcher(p.toString());
        if (!p.isAlive() || !m.find()) return false;
        android.os.Process.sendSignal(Integer.parseInt(m.group(1)), number);
        return true;
    }
    @Override public Chat.Line open() throws IOException {
        LocalSocket s = new LocalSocket();
        try { s.connect(new LocalSocketAddress(socket.getPath(), LocalSocketAddress.Namespace.FILESYSTEM)); } catch (IOException e) { s.close(); throw e; }
        return new Chat.Line() {
            @Override public InputStream in() throws IOException { return s.getInputStream(); }
            @Override public OutputStream out() throws IOException { return s.getOutputStream(); }
            // Closing alone does not wake a thread that is reading.
            @Override public void close() { try { s.shutdownInput(); s.shutdownOutput(); } catch (IOException e) { /* the other side was faster */ } try { s.close(); } catch (IOException e) { /* gone */ } }
        };
    }
    @Override public void close() { closed = true; end(); }
}
