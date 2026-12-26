import type { FlowInput } from "@agent-hub/core";

/**
 * A shipped starting point for a new Flow. `flow` is the same `FlowInput` a
 * save sends, never a second format. What only the Organization knows (a Help
 * Desk, a connection, an address) is left blank, so the editor's own checks
 * mark it as needing setup.
 *
 * Read by the gallery and by the new-Flow page on the server. The Flow Builder
 * must not import this module: it would carry the catalogue in its bundle.
 */
export interface FlowTemplate {
  id: string;
  name: string;
  /** One sentence for the gallery. */
  summary: string;
  /** What the builder tells the person that its own checks cannot. */
  notes: string[];
  flow: FlowInput;
}

export const FLOW_TEMPLATES: readonly FlowTemplate[] = [
  {
    id: "outside-hours",
    name: "Hand over outside business hours",
    summary: "Tell Visitors the team is away and offer a Help Desk.",
    notes: [
      "If the built-in Human Help Needed flow is on, move this flow above it in the list.",
    ],
    flow: {
      name: "Hand over outside business hours",
      trigger: "message",
      conditionLogic: "all",
      conditions: [
        {
          id: "context",
          kind: "conversation_context",
          description: "The Visitor asks to talk to a person or to contact support",
          examples: [],
        },
        {
          id: "schedule",
          kind: "schedule",
          mode: "business_hours",
          businessHoursId: "",
          direction: "outside",
        },
      ],
      actions: ["custom_message", "show_button"],
      customMessage:
        "Our team is away right now. Leave a message and we will reply when we are back.",
      actionSettings: {
        show_button: { type: "help_desk", label: "Leave a message", showIcon: true, icon: "headset" },
      },
    },
  },
  {
    id: "collect-lead",
    name: "Collect a lead",
    summary: "Answer the question, then ask for contact details.",
    notes: [
      "Choose a Help Desk that has a channel with a form. The form asks for the contact details.",
    ],
    flow: {
      name: "Collect a lead",
      trigger: "message",
      conditions: [
        {
          id: "context",
          kind: "conversation_context",
          description: "The Visitor asks for a price, a quote, a demo or a sales contact",
          examples: [],
        },
      ],
      actions: ["search_knowledge", "show_button"],
      actionSettings: {
        show_button: { type: "help_desk", label: "Leave your details", showIcon: true, icon: "mail" },
      },
    },
  },
  {
    id: "order-status",
    name: "Order status by API",
    summary: "Look up an order in your system and answer with its status.",
    notes: [
      "Add your API integration under Tools & Skills, with an endpoint that returns an order.",
    ],
    flow: {
      name: "Order status by API",
      trigger: "message",
      conditions: [
        {
          id: "context",
          kind: "conversation_context",
          description: "The Visitor asks where an order is or what its status is",
          examples: [],
        },
      ],
      actions: ["search_knowledge"],
      actionSettings: {
        search_knowledge: {
          searchGuidelines:
            "Use the API integration to look up the order. If the Visitor did not give an order number, ask for it. Never guess a status.",
        },
      },
    },
  },
  {
    id: "welcome",
    name: "Welcome Visitors on a page",
    summary: "Send a short greeting when the page loads.",
    notes: ["This runs on every page that carries the widget."],
    flow: {
      name: "Welcome Visitors on a page",
      trigger: "page_load",
      actions: ["notification"],
      actionSettings: {
        notification: {
          title: "Welcome",
          content: "Hi! Ask me anything about this site.",
          deliveryRule: "session",
          allowReplies: true,
          buttons: [
            { id: "ask", type: "send_text", label: "What can you do?", text: "What can you do?" },
          ],
        },
      },
    },
  },
  {
    id: "upset-visitor",
    name: "Alert the team about an upset Visitor",
    summary: "Email the team, answer, and offer a person.",
    notes: [
      "The email contains the Visitor's message only. Move this flow above broader flows in the list.",
    ],
    flow: {
      name: "Alert the team about an upset Visitor",
      trigger: "message",
      conditions: [
        {
          id: "context",
          kind: "conversation_context",
          description: "The Visitor is angry, frustrated or threatens to leave",
          examples: [
            {
              message: "This is the third time I ask and nobody helps me!",
              note: "Frustrated after several attempts",
              shouldTrigger: true,
            },
            {
              message: "If this is not fixed today I will cancel.",
              note: "Threatens to leave",
              shouldTrigger: true,
            },
            {
              message: "How do I cancel my subscription?",
              note: "A neutral question about cancelling",
              shouldTrigger: false,
            },
            {
              message: "The page shows an error when I log in.",
              note: "Reports a problem without being upset",
              shouldTrigger: false,
            },
          ],
        },
      ],
      actions: ["send_email", "search_knowledge", "show_button"],
      actionSettings: {
        send_email: { to: "" },
        show_button: { type: "help_desk", label: "Talk to a person", showIcon: true, icon: "headset" },
      },
    },
  },
  {
    id: "daily-routine",
    name: "Daily routine from a scheduler",
    summary: "Your scheduler calls the flow, which reads data and posts it to Slack.",
    notes: [
      "Save and publish first. Then call the address shown under Trigger once a day with an Organization API key.",
    ],
    flow: {
      name: "Daily routine from a scheduler",
      trigger: "http_request",
      triggerSettings: { httpRequest: { methods: ["POST"] } },
      actions: ["api_request", "connector", "respond"],
      actionSettings: {
        api_request: {
          method: "GET",
          url: "",
          // A blank path binds the whole response body.
          jsonPaths: [{ id: "summary", path: "", variable: "summary" }],
        },
        connector: {
          provider: "slack",
          action: "slack.message.post",
          params: { text: "Daily report: {{summary}}" },
        },
        respond: { status: 200, bodyTemplate: '{"ok":true}' },
      },
    },
  },
  {
    id: "case-after-approval",
    name: "Open a case after approval",
    summary: "A colleague approves before the case is created.",
    notes: [],
    flow: {
      name: "Open a case after approval",
      trigger: "message",
      conditions: [
        {
          id: "context",
          kind: "conversation_context",
          description: "The Visitor reports a problem that needs a support case",
          examples: [],
        },
      ],
      actions: ["human_review", "connector"],
      actionSettings: {
        human_review: {
          title: "Open a case?",
          message: "{{workflow.message}}",
          channel: "email",
          assignees: [],
          inputs: [{ id: "note", label: "Note", type: "long_text", required: false }],
        },
        connector: {
          provider: "salesforce",
          action: "salesforce.case.create",
          params: { subject: "{{workflow.message}}", origin: "Web" },
        },
      },
    },
  },
];

export function flowTemplate(id: string): FlowTemplate | undefined {
  return FLOW_TEMPLATES.find((template) => template.id === id);
}
