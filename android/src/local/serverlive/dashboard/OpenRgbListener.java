package local.serverlive.dashboard;

import android.content.ContentResolver;
import android.provider.Settings;
import android.util.Log;

import java.io.IOException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetSocketAddress;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.nio.ByteBuffer;

/**
 * Receives the colour OpenRGB streams to this tablet and stores it as the screen level.
 *
 * OpenRGB sends the colour of a one-LED E1.31 device to this tablet. The brightest colour
 * channel becomes the level: 0 turns the screen off, and 1 to 255 turn it on at that brightness.
 * The level lands in the global setting serverlive_screen, which the rest of the app follows.
 */
final class OpenRgbListener implements Runnable {
    private static final String TAG = "ServerLive";
    static final int PORT = 5568;
    static final int UNIVERSE = 1;
    /* First DMX slot of the LED, counted from 1. */
    static final int START_CHANNEL = 1;
    static final int PACKET_LENGTH = 126 + 512;
    private static final long STABLE_MS = 800;
    private static final int MIN_STEP = 2;
    private static final String SETTING = "serverlive_screen";

    private final ContentResolver resolver;
    private final Filter filter = new Filter();

    OpenRgbListener(ContentResolver resolver) {
        this.resolver = resolver;
    }

    /* E1.31 data packet layout (byte offsets, zero based), as sent by OpenRGB 1.1
       and checked against its packets on 2026-11-28:
         0-1    preamble length 0x0010
         18-21  root vector, 0x00000004 for a data packet
         113-114 universe
         125    DMX512 start code, 0 for lighting data
         126+   512 slot values
       Returns the brightest channel of the LED, or null for any other packet. */
    static Integer level(byte[] packet) {
        if (packet.length < PACKET_LENGTH) return null;
        ByteBuffer data = ByteBuffer.wrap(packet);
        if (data.getShort(0) != 0x0010 || data.getInt(18) != 4) return null;
        if (data.getShort(113) != UNIVERSE || Byte.toUnsignedInt(data.get(125)) != 0) return null;
        int first = 126 + START_CHANNEL - 1;
        int red = Byte.toUnsignedInt(data.get(first));
        int green = Byte.toUnsignedInt(data.get(first + 1));
        int blue = Byte.toUnsignedInt(data.get(first + 2));
        return Math.max(red, Math.max(green, blue));
    }

    /* Holds back a level until it has stopped changing, so an animation cannot flicker the screen. */
    static final class Filter {
        private Integer applied;
        private Integer candidate;
        private long candidateSince;

        /* Returns the level to apply now, or null when the screen should stay as it is. */
        synchronized Integer offer(int level, long now) {
            if (candidate == null || candidate != level) {
                candidate = level;
                candidateSince = now;
            }
            if (applied != null && Math.abs(level - applied) < MIN_STEP) return null;
            if (now - candidateSince < STABLE_MS) return null;
            applied = level;
            return level;
        }
    }

    @Override
    public void run() {
        try (DatagramSocket socket = new DatagramSocket(null)) {
            socket.setReuseAddress(true);
            socket.bind(new InetSocketAddress(PORT));
            /* A timeout lets the thread notice that the service has stopped. */
            socket.setSoTimeout(1000);
            Log.i(TAG, "OpenRGB listener on UDP port " + PORT);
            byte[] buffer = new byte[1024];
            DatagramPacket packet = new DatagramPacket(buffer, buffer.length);
            while (!Thread.currentThread().isInterrupted()) {
                try {
                    socket.receive(packet);
                } catch (SocketTimeoutException waiting) {
                    continue;
                }
                Integer level = level(buffer);
                if (level == null) continue;
                Integer wanted = filter.offer(level, System.currentTimeMillis());
                if (wanted != null) {
                    Settings.Global.putInt(resolver, SETTING, wanted);
                    Log.i(TAG, "OpenRGB screen level " + wanted);
                }
            }
        } catch (IOException | RuntimeException stopped) {
            Log.i(TAG, "OpenRGB listener stopped: " + stopped);
        }
    }
}
