# awai-webview-privacy

Stops Android WebView from contacting Google's form service (AWAI-4687).

## Design

**Problem.** As soon as a page has an input field, Android WebView sends a
request to `content-autofill.googleapis.com`. The page does not ask for it, so a
content security policy does not stop it. Five apps did this at start.

**Decision.** `FormServiceOff.apply()` sets a WebView proxy rule for the
process: only that one host goes to `http://127.0.0.1:9`, a local port that is
closed, so the request ends on the device. All other hosts keep their normal
route. This uses `ProxyController` of `androidx.webkit` with a reverse bypass
list. On the virtual device the request was gone and other network traffic
still worked. `setBlockNetworkLoads`, `setSaveFormData(false)` and the autofill
flags of the view did not stop it.

**When WebView cannot do it.** The method checks `PROXY_OVERRIDE` and
`PROXY_OVERRIDE_REVERSE_BYPASS`. Without them, or without a usable WebView, it
changes nothing, returns `false` and the app starts as before.

**Use.** Call it once, before the first WebView exists:

```kotlin
override fun onCreate(savedInstanceState: Bundle?) {
    FormServiceOff.apply()
    super.onCreate(savedInstanceState)
```

The app needs `androidx.webkit:webkit` 1.14.0 and compiles this source into its
own module (`sourceSets.java.srcDir`). An app in another repository keeps a copy
in `vendor/awai-webview-privacy` with a `provenance.json` that holds the
revision and the SHA-256 of the file.

**Do not use it in an app that sets its own WebView proxy.** A process has only
one proxy rule and the later call replaces the earlier one. `apps/itonami` sets
one in `AgentTransportPlugin.kt`, so this package is not used there. To stop the
request in Itonami, its own rule has to list the host too.

## Who uses it

- Every app built on `HostActivity` (Home, Store, Yotei, Torihiki): it makes the call before it creates its WebView.
  `android/build.py` compiles this source and the pinned `webkit-1.14.0-classes.jar` into each of them (AWAI-4999).
- The account windows of Home, which have a WebView of their own.
- The Tauri apps here that use the network: Murakumo Net, Horei, Data contribution.
- In their own repositories: Hozon, Dougaka, Torihiki.

## Test

`node --test packages/awai-webview-privacy/test/form-service-off.test.mts`
(needs a JDK). It checks the rule against stand-ins for `androidx.webkit` and
compiles the source against the real library. It also fails when an app in this
repository creates a WebView without this call before it.
