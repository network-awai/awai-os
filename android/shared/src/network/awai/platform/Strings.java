package network.awai.platform;

import android.content.Context;
import android.os.LocaleList;
import java.util.Locale;

/** Package-independent Android string resource and active locale lookup. */
public final class Strings {
    private Strings() {}

    public static Locale locale(Context context) {
        if (context != null && context.getResources() != null) {
            LocaleList locales = context.getResources().getConfiguration().getLocales();
            if (locales != null && !locales.isEmpty()) {
                Locale first = locales.get(0);
                if (first != null) return first;
            }
        }
        return Locale.getDefault();
    }

    public static String get(Context context, String name, Object... args) {
        int id = context.getResources().getIdentifier(name, "string", context.getPackageName());
        if (id == 0) return name;
        return args.length == 0 ? context.getString(id) : context.getString(id, args);
    }
}
