// Flow 21 setup and teardown (R-040): delete every calendar block titled "Maestro Test Event…"
// the coach has in the next two weeks, whatever the flow's outcome. Flow 21 creates the event and
// deletes it in the UI; when a step failed in between (Android nightly 48380938242, 9 Dec 2026),
// the event stayed on the seeded Monday and pushed "E2E Academy Class" below the fold of flow 32's
// day sheet. Block events carry ids "block-<id>-<start>" and the block's id as originalId (flows 93, 94).
var api = typeof API_BASE === "undefined" ? "http://localhost:5001" : API_BASE;
var login = http.post(api + "/api/auth/login", {
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ username: "e2e-coach", password: "E2eCoach123!" }),
});
var auth = { "Content-Type": "application/json", Authorization: "Bearer " + json(login.body).accessToken };

function day(n) {
  var d = new Date(Date.now() + n * 86400000);
  var m = d.getMonth() + 1, dd = d.getDate();
  return d.getFullYear() + "-" + (m < 10 ? "0" + m : "" + m) + "-" + (dd < 10 ? "0" + dd : "" + dd);
}

var events = json(http.get(api + "/api/app/calendar?from=" + day(0) + "T00:00:00&to=" + day(15) + "T23:59:59", { headers: auth }).body);
var seen = {};
var cleared = 0;
for (var i = 0; i < events.length; i++) {
  var e = events[i];
  if (String(e.id).indexOf("block-") === 0 && String(e.title).indexOf("Maestro Test Event") === 0 && !seen[e.originalId]) {
    seen[e.originalId] = true;
    http.request(api + "/api/app/calendar_block/" + e.originalId, { method: "DELETE", headers: auth, body: "{}" });
    cleared++;
  }
}
output.eventDetailCleared = cleared;
