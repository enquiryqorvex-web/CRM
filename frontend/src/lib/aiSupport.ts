/* AI Support: knowledge the WhatsApp AI answers from, questions it couldn't answer, and the overview dashboard. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";

export type KnowledgeKind = "text" | "faq" | "file" | "website";
export interface Knowledge {
  id: number;
  kind: KnowledgeKind;
  title: string;
  content: string;
  source: string | null;
  enabled: boolean;
  chars: number;
  created_by_name: string | null;
  updated_at: string;
}
export interface KnowledgeList {
  items: Knowledge[];
  total_chars: number;
  max_chars: number;
}
export type QuestionStatus = "open" | "answered" | "ignored";
export interface AiQuestion {
  id: number;
  question: string;
  asked: number;
  status: QuestionStatus;
  answer: string | null;
  conversation_id: number | null;
  last_asked_at: string;
}
export interface AiOverview {
  days: number;
  assistant_enabled: boolean;
  approve_mode: boolean;
  chats: number;
  ai_only_chats: number;
  handed_chats: number;
  ai_replies: number;
  staff_replies: number;
  after_hours_replies: number;
  avg_ai_reply_seconds: number | null;
  handoffs: number;
  handoff_reasons: Record<string, number>;
  hours_saved: number;
  money_saved: number;
  minutes_per_reply: number;
  staff_hourly_cost: number;
  open_questions: number;
  knowledge_items: number;
  pending_drafts: number;
  daily: { date: string; ai_replies: number; staff_replies: number; handoffs: number }[];
}

const A = "/api/ai-support";
const K = { knowledge: ["ai-support", "knowledge"], questions: (s: QuestionStatus) => ["ai-support", "questions", s], overview: (d: number) => ["ai-support", "overview", d] };

function useInvalidate() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ["ai-support"] });
}

export function useKnowledge() {
  return useQuery({ queryKey: K.knowledge, queryFn: async () => (await api.get<KnowledgeList>(`${A}/knowledge`)).data });
}
export function useAddKnowledge() {
  const inv = useInvalidate();
  return useMutation({
    mutationFn: async (body: { kind: "text" | "faq"; title: string; content: string }) => (await api.post<Knowledge>(`${A}/knowledge`, body)).data,
    onSuccess: () => inv(),
  });
}
export function useUploadKnowledge() {
  const inv = useInvalidate();
  return useMutation({
    mutationFn: async (file: File) => {
      const fd = new FormData();
      fd.append("file", file, file.name);
      return (await api.post<Knowledge>(`${A}/knowledge/upload`, fd)).data;
    },
    onSuccess: () => inv(),
  });
}
export function useAddWebsite() {
  const inv = useInvalidate();
  return useMutation({
    mutationFn: async (url: string) => (await api.post<Knowledge>(`${A}/knowledge/website`, { url })).data,
    onSuccess: () => inv(),
  });
}
export function useEditKnowledge() {
  const inv = useInvalidate();
  return useMutation({
    mutationFn: async ({ id, ...body }: { id: number; title?: string; content?: string; enabled?: boolean }) =>
      (await api.patch<Knowledge>(`${A}/knowledge/${id}`, body)).data,
    onSuccess: () => inv(),
  });
}
export function useDeleteKnowledge() {
  const inv = useInvalidate();
  return useMutation({ mutationFn: async (id: number) => api.delete(`${A}/knowledge/${id}`), onSuccess: () => inv() });
}
export function useSearchKnowledge() {
  return useMutation({ mutationFn: async (q: string) => (await api.get<{ context: string }>(`${A}/knowledge/search`, { params: { q } })).data.context });
}

export function useAiQuestions(status: QuestionStatus) {
  return useQuery({
    queryKey: K.questions(status),
    queryFn: async () => (await api.get<{ items: AiQuestion[]; counts: Record<QuestionStatus, number> }>(`${A}/questions`, { params: { status } })).data,
  });
}
export function useAnswerQuestion() {
  const inv = useInvalidate();
  return useMutation({
    mutationFn: async ({ id, ...body }: { id: number; answer: string; question?: string }) => (await api.post<AiQuestion>(`${A}/questions/${id}/answer`, body)).data,
    onSuccess: () => inv(),
  });
}
export function useQuestionStatus() {
  const inv = useInvalidate();
  return useMutation({
    mutationFn: async ({ id, status }: { id: number; status: "open" | "ignored" }) => (await api.post<AiQuestion>(`${A}/questions/${id}/status`, { status })).data,
    onSuccess: () => inv(),
  });
}

export function useAiOverview(days: number) {
  return useQuery({ queryKey: K.overview(days), queryFn: async () => (await api.get<AiOverview>(`${A}/overview`, { params: { days } })).data, refetchInterval: 60_000 });
}
