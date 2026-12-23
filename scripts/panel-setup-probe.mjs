// Claim only the disposable loopback panel started by a distribution check.
export function claimTestPanel(base, password, output) {
  const url = new URL("/setup", base);
  if (url.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new Error("The setup probe requires a loopback panel");
  }

  // This is the startup line documented for terminal and Docker operators.
  const code = /^[ \t]*\[Setup\] Setup code: ([A-F0-9]{8})[ \t\r]*$/m.exec(output)?.[1];
  if (!code) throw new Error("The test instance did not print a setup code");

  return fetch(url, {
    method: "POST",
    redirect: "manual",
    body: new URLSearchParams({ password, confirm: password, code }),
  });
}
