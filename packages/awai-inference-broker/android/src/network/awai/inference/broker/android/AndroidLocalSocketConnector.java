package network.awai.inference.broker.android;

import android.net.LocalSocket;
import android.net.LocalSocketAddress;
import android.os.Process;
import android.system.ErrnoException;
import android.system.Os;
import android.system.StructStat;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.file.Path;
import network.awai.inference.broker.InVmOllamaRuntimeClient;

/**
 * Direct Android AF_UNIX filesystem socket connector using android.net.LocalSocket and
 * android.system.Os.lstat (zero TCP sockets, zero android.permission.INTERNET).
 */
public final class AndroidLocalSocketConnector implements InVmOllamaRuntimeClient.UnixSocketConnector {
    private static final int SOCKET_BUFFER_BYTES = 65536;

    @Override
    public InVmOllamaRuntimeClient.UnixStreamConnection connect(
            String socketPath, int connectTimeoutMs, int readTimeoutMs) throws IOException {
        LocalSocket socket = new LocalSocket(LocalSocket.SOCKET_STREAM);
        try {
            LocalSocketAddress addr =
                    new LocalSocketAddress(socketPath, LocalSocketAddress.Namespace.FILESYSTEM);
            socket.connect(addr);
            socket.setSoTimeout(readTimeoutMs);
            try {
                socket.setSendBufferSize(SOCKET_BUFFER_BYTES);
                socket.setReceiveBufferSize(SOCKET_BUFFER_BYTES);
            } catch (IOException ignored) {
                // Keep kernel defaults if SO_SNDBUF/SO_RCVBUF tuning is restricted.
            }
            InputStream in = socket.getInputStream();
            OutputStream out = socket.getOutputStream();
            return new InVmOllamaRuntimeClient.UnixStreamConnection() {
                @Override
                public InputStream getInputStream() {
                    return in;
                }

                @Override
                public OutputStream getOutputStream() {
                    return out;
                }

                @Override
                public void close() throws IOException {
                    socket.close();
                }
            };
        } catch (IOException | RuntimeException e) {
            try {
                socket.close();
            } catch (IOException ignored) {
            }
            throw e;
        }
    }

    @Override
    public InVmOllamaRuntimeClient.StatInfo lstat(Path path) throws IOException {
        try {
            StructStat st = Os.lstat(path.toString());
            return new InVmOllamaRuntimeClient.StatInfo(st.st_mode, st.st_uid);
        } catch (ErrnoException e) {
            throw new IOException("Os.lstat failed", e);
        }
    }

    @Override
    public int currentProcessUid() {
        return Process.myUid();
    }
}
