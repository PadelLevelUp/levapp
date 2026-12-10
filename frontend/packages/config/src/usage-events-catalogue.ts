/**
 * client.usage-events (PAD-957) rule 1: the one catalogue of usage events, for web and iOS. An event not
 * here is never sent; a property not declared for its event is dropped (`sanitiseUsageEvent`). Properties
 * are enumerations, booleans, counts and durations only (rule 4). The server checks events against its own
 * copy, `backend/padel_app/data/usage_events_catalogue.json`, which must stay identical (criterion 9).
 * Nothing in the apps imports this yet: the client wave comes after the owner's legal check (spec, Waves).
 */
export type UsagePropertySpec =
  | { type: "enum"; values: string[] }
  | { type: "boolean" }
  | { type: "count" }
  | { type: "duration" };

export interface UsageEventsCatalogue {
  version: number;
  common: string[];
  events: Record<string, Record<string, UsagePropertySpec>>;
  screens: { web: Record<string, string>; ios: Record<string, string> };
}

export const USAGE_EVENTS_CATALOGUE: UsageEventsCatalogue = {
  "version": 1,
  "common": [
    "platform",
    "app_version",
    "role",
    "locale",
    "session"
  ],
  "events": {
    "screen_viewed": {
      "screen": {
        "type": "enum",
        "values": [
          "absences",
          "attendance",
          "availability",
          "calendar",
          "class_detail",
          "class_evaluations",
          "class_new",
          "class_request_wizard",
          "class_requests",
          "club_onboarding",
          "coach_pending",
          "competencies",
          "connect",
          "contact",
          "conversation",
          "conversation_new",
          "dashboard",
          "delete_account",
          "evaluations",
          "event_detail",
          "event_new",
          "forgot_password",
          "home",
          "invite_coach",
          "invite_player",
          "join_coach",
          "legal_catch_up",
          "login",
          "messages",
          "player_absences",
          "player_attendance",
          "player_detail",
          "player_evaluations",
          "player_new",
          "players",
          "presences",
          "privacy",
          "register",
          "settings",
          "setup",
          "share_evaluation",
          "signup",
          "signup_complete",
          "support",
          "terms",
          "training",
          "training_exercises",
          "training_groups",
          "verify_email"
        ]
      }
    },
    "control_clicked": {
      "screen": {
        "type": "enum",
        "values": [
          "absences",
          "attendance",
          "availability",
          "calendar",
          "class_detail",
          "class_evaluations",
          "class_new",
          "class_request_wizard",
          "class_requests",
          "club_onboarding",
          "coach_pending",
          "competencies",
          "connect",
          "contact",
          "conversation",
          "conversation_new",
          "dashboard",
          "delete_account",
          "evaluations",
          "event_detail",
          "event_new",
          "forgot_password",
          "home",
          "invite_coach",
          "invite_player",
          "join_coach",
          "legal_catch_up",
          "login",
          "messages",
          "player_absences",
          "player_attendance",
          "player_detail",
          "player_evaluations",
          "player_new",
          "players",
          "presences",
          "privacy",
          "register",
          "settings",
          "setup",
          "share_evaluation",
          "signup",
          "signup_complete",
          "support",
          "terms",
          "training",
          "training_exercises",
          "training_groups",
          "verify_email"
        ]
      },
      "control": {
        "type": "enum",
        "values": [
          "availability_new_block",
          "calendar_new_class",
          "class_notify",
          "class_remind",
          "class_request_new",
          "dashboard_new_class",
          "messages_new_conversation",
          "players_add"
        ]
      }
    },
    "class_request_started": {
      "kind": {
        "type": "enum",
        "values": [
          "single",
          "recurring"
        ]
      }
    },
    "class_request_submitted": {
      "step_reached": {
        "type": "count"
      },
      "kind": {
        "type": "enum",
        "values": [
          "single",
          "recurring"
        ]
      }
    },
    "class_request_decided": {
      "decision": {
        "type": "enum",
        "values": [
          "approved",
          "declined"
        ]
      }
    },
    "availability_block_created": {
      "recurring": {
        "type": "boolean"
      }
    },
    "availability_block_deleted": {
      "recurring": {
        "type": "boolean"
      }
    },
    "reminder_sent": {
      "channel": {
        "type": "enum",
        "values": [
          "push",
          "in_app"
        ]
      }
    },
    "reminder_answered": {
      "channel": {
        "type": "enum",
        "values": [
          "push",
          "in_app"
        ]
      },
      "answer": {
        "type": "enum",
        "values": [
          "yes",
          "no"
        ]
      }
    },
    "evaluation_started": {},
    "evaluation_saved": {
      "categories_count": {
        "type": "count"
      }
    },
    "evaluation_shared": {
      "categories_count": {
        "type": "count"
      }
    },
    "message_sent": {
      "conversation_kind": {
        "type": "enum",
        "values": [
          "direct",
          "group"
        ]
      },
      "has_attachment": {
        "type": "boolean"
      }
    },
    "message_thread_opened": {
      "unread_count_bucket": {
        "type": "enum",
        "values": [
          "0",
          "1-5",
          "6+"
        ]
      }
    },
    "flow_abandoned": {
      "flow": {
        "type": "enum",
        "values": [
          "class_request",
          "evaluation",
          "availability_block"
        ]
      },
      "step_reached": {
        "type": "count"
      }
    }
  },
  "screens": {
    "web": {
      "/": "home",
      "/dashboard": "dashboard",
      "/calendar": "calendar",
      "/players": "players",
      "/players/:playerId": "player_detail",
      "/players/:playerId/absences": "player_absences",
      "/players/:playerId/attendance": "player_attendance",
      "/messages": "messages",
      "/messages/:id": "conversation",
      "/presences": "presences",
      "/training": "training",
      "/training/exercises": "training_exercises",
      "/training/groups": "training_groups",
      "/availability": "availability",
      "/settings": "settings",
      "/absences": "absences",
      "/attendance": "attendance",
      "/class-requests": "class_requests",
      "/evaluations": "evaluations",
      "/register/:userId": "register",
      "/auth": "login",
      "/signup": "signup",
      "/signup/complete": "signup_complete",
      "/forgot-password": "forgot_password",
      "/verify-email": "verify_email",
      "/legal-catch-up": "legal_catch_up",
      "/club-onboarding": "club_onboarding",
      "/coach-pending": "coach_pending",
      "/connect": "connect",
      "/setup": "setup",
      "/invite/coach/:token": "invite_coach",
      "/invite/player/:token": "invite_player",
      "/join/coach/:token": "join_coach",
      "/privacy": "privacy",
      "/terms": "terms",
      "/support": "support",
      "/contacto": "contact",
      "/delete-account": "delete_account"
    },
    "ios": {
      "index": "home",
      "(tabs)/dashboard": "dashboard",
      "(tabs)/calendar": "calendar",
      "(tabs)/players": "players",
      "(tabs)/messages": "messages",
      "(tabs)/presences": "presences",
      "(tabs)/training": "training",
      "(tabs)/availability": "availability",
      "player/[playerId]": "player_detail",
      "player/new": "player_new",
      "conversation/[id]": "conversation",
      "conversation/new": "conversation_new",
      "class/[id]": "class_detail",
      "class/new": "class_new",
      "event/[id]": "event_detail",
      "event/new": "event_new",
      "settings": "settings",
      "absences": "absences",
      "attendance": "attendance",
      "class-requests": "class_requests",
      "class-request-wizard": "class_request_wizard",
      "evaluations": "evaluations",
      "class-evaluations": "class_evaluations",
      "player-evaluations/[playerId]": "player_evaluations",
      "share-evaluation": "share_evaluation",
      "competencies": "competencies",
      "register/[userId]": "register",
      "login": "login",
      "signup": "signup",
      "forgot-password": "forgot_password",
      "verify-email": "verify_email",
      "legal-catch-up": "legal_catch_up",
      "club-onboarding": "club_onboarding",
      "coach-pending": "coach_pending",
      "connect": "connect",
      "setup-guide": "setup",
      "invite/coach/[token]": "invite_coach",
      "invite/player/[token]": "invite_player",
      "join/coach/[token]": "join_coach"
    }
  }
};
