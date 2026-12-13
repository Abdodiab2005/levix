// Desktop browsers open the WebSocket first and fall back to HTTP long-polling.
//
// The Android app reaches the panel through WebView request interception, and
// Node listens on a unix socket there. Interception never sees a WebSocket: the
// WebView would open a real TCP connection to 127.0.0.1:3001, where any other
// app on the phone may listen, send it the session cookie, and accept the QR
// codes it pushes. Inside the app (`window.LevixHost` exists) the socket uses
// polling only, which goes through interception like every other request.
export function dashboardSocketOptions(host = globalThis.window) {
  const options = {
    path: "/socket.io",
    reconnectionAttempts: 10,
    reconnectionDelay: 2000,
  };
  if (host?.LevixHost) return { ...options, transports: ["polling"], upgrade: false };
  return { ...options, transports: ["websocket", "polling"], tryAllTransports: true };
}
