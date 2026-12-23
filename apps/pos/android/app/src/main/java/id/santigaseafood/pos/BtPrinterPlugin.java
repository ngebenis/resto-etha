package id.santigaseafood.pos;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothSocket;
import android.content.Context;
import android.os.Build;
import android.util.Base64;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.IOException;
import java.io.OutputStream;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Printer thermal Bluetooth Classic (SPP/RFCOMM) untuk struk kasir.
 * Printer harus sudah dipasangkan (pair) lewat Pengaturan Android; plugin ini hanya mendaftar perangkat yang sudah
 * terpasang dan mengirim byte ESC/POS. Satu pekerjaan = satu koneksi (buka, kirim, tutup) agar tahan putus-nyambung.
 */
@CapacitorPlugin(
    name = "BtPrinter",
    permissions = {
        @Permission(alias = "connect", strings = { Manifest.permission.BLUETOOTH_CONNECT }),
    }
)
public class BtPrinterPlugin extends Plugin {
    private static final UUID SPP = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");
    private static final int CHUNK = 512;
    private final ExecutorService io = Executors.newSingleThreadExecutor();

    private boolean needsRuntimePermission() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.S;
    }

    private boolean granted() {
        return !needsRuntimePermission() || getPermissionState("connect") == com.getcapacitor.PermissionState.GRANTED;
    }

    private BluetoothAdapter adapter() {
        BluetoothManager m = (BluetoothManager) getContext().getSystemService(Context.BLUETOOTH_SERVICE);
        return m == null ? null : m.getAdapter();
    }

    @PluginMethod
    public void status(PluginCall call) {
        BluetoothAdapter a = adapter();
        JSObject o = new JSObject();
        o.put("supported", a != null);
        o.put("enabled", a != null && a.isEnabled());
        o.put("permissionGranted", granted());
        call.resolve(o);
    }

    @PluginMethod
    public void requestAccess(PluginCall call) {
        if (granted()) { call.resolve(new JSObject().put("granted", true)); return; }
        requestPermissionForAlias("connect", call, "accessCallback");
    }

    @PermissionCallback
    private void accessCallback(PluginCall call) {
        call.resolve(new JSObject().put("granted", granted()));
    }

    @SuppressLint("MissingPermission")
    @PluginMethod
    public void listPaired(PluginCall call) {
        if (!granted()) { call.reject("Izin Bluetooth belum diberikan", "PERMISSION"); return; }
        BluetoothAdapter a = adapter();
        if (a == null) { call.reject("Perangkat tidak punya Bluetooth", "UNSUPPORTED"); return; }
        if (!a.isEnabled()) { call.reject("Bluetooth mati. Nyalakan Bluetooth di tablet.", "DISABLED"); return; }
        JSArray list = new JSArray();
        Set<BluetoothDevice> bonded = a.getBondedDevices();
        if (bonded != null) {
            for (BluetoothDevice d : bonded) {
                JSObject o = new JSObject();
                o.put("name", d.getName() == null ? d.getAddress() : d.getName());
                o.put("address", d.getAddress());
                list.put(o);
            }
        }
        call.resolve(new JSObject().put("devices", list));
    }

    @SuppressLint("MissingPermission")
    @PluginMethod
    public void print(PluginCall call) {
        final String address = call.getString("address");
        final String b64 = call.getString("dataBase64");
        if (address == null || b64 == null) { call.reject("address dan dataBase64 wajib", "BAD_ARGS"); return; }
        if (!granted()) { call.reject("Izin Bluetooth belum diberikan", "PERMISSION"); return; }
        final BluetoothAdapter a = adapter();
        if (a == null || !a.isEnabled()) { call.reject("Bluetooth mati atau tidak tersedia", "DISABLED"); return; }
        final byte[] data;
        try { data = Base64.decode(b64, Base64.DEFAULT); } catch (IllegalArgumentException e) { call.reject("Data cetak tidak valid", "BAD_ARGS"); return; }

        io.execute(() -> {
            BluetoothSocket socket = null;
            try {
                BluetoothDevice dev = a.getRemoteDevice(address);
                a.cancelDiscovery();
                socket = dev.createRfcommSocketToServiceRecord(SPP);
                socket.connect();
                OutputStream out = socket.getOutputStream();
                for (int i = 0; i < data.length; i += CHUNK) {
                    out.write(data, i, Math.min(CHUNK, data.length - i));
                    out.flush();
                    Thread.sleep(20); // buffer printer murah kecil; beri jeda agar tidak overflow
                }
                out.flush();
                Thread.sleep(300); // biarkan printer menerima byte terakhir sebelum soket ditutup
                call.resolve(new JSObject().put("bytes", data.length));
            } catch (IllegalArgumentException e) {
                call.reject("Alamat Bluetooth tidak valid", "BAD_ARGS");
            } catch (IOException e) {
                call.reject("Tidak bisa terhubung ke printer (nyalakan printer, dekatkan, pastikan sudah dipasangkan): " + e.getMessage(), "CONNECT");
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                call.reject("Pencetakan dibatalkan", "INTERRUPTED");
            } finally {
                if (socket != null) { try { socket.close(); } catch (IOException ignored) { } }
            }
        });
    }

    @Override
    protected void handleOnDestroy() {
        io.shutdownNow();
    }
}
