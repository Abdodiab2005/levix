# Preserve the JavaScript-callable API of the Android WebView bridge.
# The default Android rules cover @JavascriptInterface too; keep the contract
# explicit here without keeping the entire host package or disabling R8.
# WebView only exposes a method whose @JavascriptInterface annotation survives
# at run time; proguard-android-optimize.txt keeps RuntimeVisibleAnnotations.
-keepclassmembers class net.leviro.levix.PanelBridge {
    @android.webkit.JavascriptInterface <methods>;
}

# No other rule is needed for the host:
# - Node.js and FFmpeg run as child processes of libnode.so and libffmpeg.so
#   from nativeLibraryDir (NodeRuntime.kt). There is no JNI and no
#   System.loadLibrary, so R8 never sees a native method of the app.
# - The host reflects on nothing and looks up no resource by name.
# - Play Billing, Play app update and Play review ship their own consumer rules.
