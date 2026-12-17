// Audit findings (Phase 1):
// - Live message updates currently come from SSE (/api/app/events) while the app is open.
// - No service worker registration existed in the frontend yet.
// - Auth token is stored in localStorage and sent via Authorization bearer on API calls.
self.addEventListener("push", (event) => {
  if (!event.data) return;

  let payload = {};
  try {
    payload = event.data.json();
  } catch (error) {
    payload = {};
  }

  const title = payload.title || "New message";
  const body = payload.body || "You received a new message";
  const url = payload.url || "/";

  const options = { body, icon: "/icons/192.png", data: { url } };
  // notifications.push-actions rule 12 (PAD-936): the server's Yes/No, titled in the person's language,
  // for an unanswered question. A browser that cannot show buttons ignores them (Safari).
  if (Array.isArray(payload.actions) && payload.actions.length && payload.messageId != null) {
    options.data = { url, messageId: payload.messageId, conversationId: payload.conversationId };
    options.actions = payload.actions;
  }

  event.waitUntil(self.registration.showNotification(title, options));
});

// Rule 12: a button's answer waiting for the window this worker opened. In memory only: handed out
// once, forgotten after a minute; a worker stopped in the meantime loses it and nothing is answered.
const PENDING_ACTION_MS = 60 * 1000;
let pendingAction = null;

function pushActionOf(event) {
  const data = event.notification?.data || {};
  if ((event.action !== "yes" && event.action !== "no") || data.messageId == null) return null;
  return { type: "push-action", messageId: data.messageId, conversationId: data.conversationId, action: event.action };
}

self.addEventListener("message", (event) => {
  if (event.data?.type !== "push-action-pending?") return;
  const pending = pendingAction;
  pendingAction = null;
  if (pending && Date.now() - pending.at < PENDING_ACTION_MS && event.source) {
    event.source.postMessage(pending.message);
  }
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = event.notification?.data?.url || "/";

  // PAD-532: a destination on another origin (the staff console's approvals page) opens in a new
  // window; it never takes the user's open LevApp tab away from what they were doing.
  if (new URL(targetUrl, self.location.origin).origin !== self.location.origin) {
    event.waitUntil(clients.openWindow ? clients.openWindow(targetUrl) : Promise.resolve());
    return;
  }

  // Rule 12: a Yes or No hands the answer to the page, which posts it with its own session. The worker
  // posts nothing, never navigates the open window (that would reload it and lose the message) and
  // never puts the answer in an address.
  const action = pushActionOf(event);
  if (action) {
    event.waitUntil(
      clients.matchAll({ type: "window", includeUncontrolled: true }).then((windowClients) => {
        for (const client of windowClients) {
          if ("focus" in client) {
            client.postMessage(action);
            return client.focus();
          }
        }
        pendingAction = { message: action, at: Date.now() };
        return clients.openWindow ? clients.openWindow(targetUrl) : undefined;
      })
    );
    return;
  }

  event.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if ("focus" in client) {
          client.navigate(targetUrl);
          return client.focus();
        }
      }
      if (clients.openWindow) {
        return clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
