/* Helpers for WhatsApp Flow Templates (chatbot conversation flows): ids, defaults, checks, layout. */
import type { FlowNode, FlowNodeType, WaFlowIn } from "@/lib/whatsapp";

export const MAX_NODES = 60;
export const MAX_TEXT = 1024;
export const MAX_LABEL = 24;
export const MAX_OPTIONS = 10;
export const NODE_W = 300;

export const newId = (p = "n") => `${p}_${Math.random().toString(36).slice(2, 9)}`;

export const NODE_META: Record<FlowNodeType, { label: string; hint: string; head: string; dot: string }> = {
  start: { label: "Trigger node", hint: "First message, sent when a trigger keyword arrives", head: "bg-brand-50 text-brand-800 border-brand-200", dot: "bg-brand-500" },
  message: { label: "Message", hint: "Text with reply options", head: "bg-sky-50 text-sky-800 border-sky-200", dot: "bg-sky-500" },
  question: { label: "Question", hint: "Saves the customer's answer into the lead", head: "bg-violet-50 text-violet-800 border-violet-200", dot: "bg-violet-500" },
  handoff: { label: "Hand-off", hint: "Passes the chat to a person", head: "bg-orange-50 text-orange-800 border-orange-200", dot: "bg-orange-500" },
  end: { label: "End", hint: "Closes the flow", head: "bg-stone-100 text-stone-700 border-stone-200", dot: "bg-stone-500" },
  fallback: { label: "Fallback node", hint: "Sent when a reply matches no option", head: "bg-amber-50 text-amber-800 border-amber-200", dot: "bg-amber-500" },
};

export const SAVE_FIELDS: { value: string; label: string }[] = [
  { value: "name", label: "Name" },
  { value: "email", label: "Email" },
  { value: "city", label: "City" },
  { value: "company", label: "Company" },
  { value: "requirement", label: "Requirement" },
  { value: "budget", label: "Budget" },
];

export function makeNode(type: FlowNodeType, x = 40, y = 60): FlowNode {
  const text: Record<FlowNodeType, string> = {
    start: "",
    message: "",
    question: "",
    handoff: "Thank you! A member of our team will reply to you here shortly.",
    end: "Thank you! Have a great day.",
    fallback: "Sorry, I didn't get that. Please choose one of the options.",
  };
  return { id: type === "start" ? "start" : type === "fallback" ? "fallback" : newId(), type, title: "", text: text[type], options: [], next: null, save_to: null, x, y };
}

export function emptyFlow(): WaFlowIn {
  return { name: "", description: null, category: "Lead Generation", status: "standby", keywords: [], nodes: [makeNode("start", 40, 60), makeNode("fallback", 40, 520)] };
}

/** Ids a node points to (options first, then `next`). */
export function targets(n: FlowNode): string[] {
  return [...n.options.map((o) => o.next), n.next].filter((x): x is string => !!x);
}

export function reachable(nodes: FlowNode[]): Set<string> {
  const by = new Map(nodes.map((n) => [n.id, n]));
  const start = nodes.find((n) => n.type === "start");
  const seen = new Set<string>();
  const q = start ? [start.id] : [];
  while (q.length) {
    const id = q.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const n = by.get(id);
    if (n) q.push(...targets(n).filter((t) => by.has(t)));
  }
  return seen;
}

export const nodeName = (n: FlowNode, i?: number) => n.title.trim() || `${NODE_META[n.type].label}${i !== undefined && n.type !== "start" && n.type !== "fallback" ? ` ${i}` : ""}`;

/** Plain-English problems, worst first. */
export function flowIssues(f: Pick<WaFlowIn, "nodes" | "keywords">): { node: string | null; text: string }[] {
  const out: { node: string | null; text: string }[] = [];
  const seen = reachable(f.nodes);
  const names = labelMap(f.nodes);
  if (!f.keywords.length) out.push({ node: null, text: "Add at least one trigger keyword (Basic info)" });
  for (const n of f.nodes) {
    const nm = names.get(n.id) ?? n.id;
    if (!n.text.trim()) out.push({ node: n.id, text: n.type === "start" ? "Welcome message is empty" : `${nm}: message is empty` });
    n.options.forEach((o, i) => {
      if (!o.label.trim()) out.push({ node: n.id, text: `${nm}: option ${i + 1} has no label` });
      else if (!o.next) out.push({ node: n.id, text: `${nm}: option "${o.label}" doesn't go anywhere` });
    });
    if (n.type === "question") {
      if (!n.save_to) out.push({ node: n.id, text: `${nm}: choose where to save the answer` });
      if (!n.next) out.push({ node: n.id, text: `${nm}: choose where to go after the answer` });
    }
    if (n.type !== "start" && n.type !== "fallback" && !seen.has(n.id)) out.push({ node: n.id, text: `${nm} can't be reached from the trigger node` });
  }
  return out;
}

/** "Message 2", "Question 1"… numbered by type, in node order. */
export function labelMap(nodes: FlowNode[]): Map<string, string> {
  const count: Partial<Record<FlowNodeType, number>> = {};
  const m = new Map<string, string>();
  for (const n of nodes) {
    count[n.type] = (count[n.type] ?? 0) + 1;
    m.set(n.id, nodeName(n, count[n.type]));
  }
  return m;
}

/** Rough rendered height of a node card (used for layout before measuring). */
export function estHeight(n: FlowNode): number {
  let h = 190; // header + title + textarea
  if (n.type === "start" || n.type === "message") h += 44 + n.options.length * 46 + (n.options.length ? 0 : 56);
  if (n.type === "question") h += 120;
  return h + 40;
}

/** BFS columns left to right from the trigger node; unreachable nodes in a last column; fallback under the trigger. */
export function autoAlign(nodes: FlowNode[], heights: Record<string, number> = {}): FlowNode[] {
  const by = new Map(nodes.map((n) => [n.id, n]));
  const start = nodes.find((n) => n.type === "start");
  const level = new Map<string, number>();
  if (start) {
    level.set(start.id, 0);
    const q = [start.id];
    while (q.length) {
      const id = q.shift()!;
      for (const t of targets(by.get(id)!)) {
        if (by.has(t) && !level.has(t) && by.get(t)!.type !== "fallback") {
          level.set(t, level.get(id)! + 1);
          q.push(t);
        }
      }
    }
  }
  const maxL = Math.max(0, ...level.values());
  const cols: FlowNode[][] = [];
  for (const n of nodes) {
    if (n.type === "fallback") continue;
    const l = level.get(n.id) ?? maxL + 1;
    (cols[l] ??= []).push(n);
  }
  const pos = new Map<string, { x: number; y: number }>();
  const GAP_X = 380, GAP_Y = 40, TOP = 40, LEFT = 40;
  cols.forEach((col, l) => {
    let y = TOP;
    for (const n of col) {
      pos.set(n.id, { x: LEFT + l * GAP_X, y });
      y += (heights[n.id] ?? estHeight(n)) + GAP_Y;
    }
  });
  const fb = nodes.find((n) => n.type === "fallback");
  if (fb) {
    const s = start ? pos.get(start.id) : undefined;
    const below = s && start ? s.y + (heights[start.id] ?? estHeight(start)) + 60 : TOP;
    pos.set(fb.id, { x: LEFT, y: Math.max(below, (cols[0] ?? []).reduce((y, n) => Math.max(y, (pos.get(n.id)?.y ?? 0) + (heights[n.id] ?? estHeight(n)) + GAP_Y), TOP)) });
  }
  return nodes.map((n) => ({ ...n, ...(pos.get(n.id) ?? { x: n.x, y: n.y }) }));
}

/** Remove a node and every reference to it. */
export function removeNode(nodes: FlowNode[], id: string): FlowNode[] {
  return nodes
    .filter((n) => n.id !== id)
    .map((n) => ({ ...n, next: n.next === id ? null : n.next, options: n.options.map((o) => (o.next === id ? { ...o, next: null } : o)) }));
}
