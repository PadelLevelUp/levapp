// Flow 15 teardown (R-040): put the seeded class's name back to "E2E Academy Class", even when a
// step failed halfway. Flow 15 renames the class and reverts it in the UI; when the revert fails
// (on Android, 9 Dec 2026: the caret landed inside the longer name and left its tail), the rename
// stayed in the database and every later flow that looks for "E2E Academy Class" went red.
// Runs from onFlowComplete. Renames back any class in the next two weeks whose title starts with
// "E2E Academy" (the flow's "E2E Academy Edit", or a revert with a tail) but is not the seeded name.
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

var SEEDED = "E2E Academy Class";
var events = json(http.get(api + "/api/app/calendar?from=" + day(0) + "T00:00:00&to=" + day(15) + "T23:59:59", { headers: auth }).body);
var restored = 0;
for (var i = 0; i < events.length; i++) {
  var e = events[i];
  var title = String(e.title);
  if (e.type === "class" && title !== SEEDED && title.indexOf("E2E Academy") === 0) {
    http.post(api + "/api/app/edit_class", { headers: auth, body: JSON.stringify({ event: e, scope: "single", updates: { name: SEEDED } }) });
    restored++;
  }
}
output.classEditRestored = restored;
