export interface InputField {
  name: string;
  description?: string;

}

/** What a run launched here is waiting for: a form, or an agent's question. */
export interface InputRequest {
  requestId: string;
  flowId: string;
  task: string;
  kind: "form" | "question";
  prompt: string;
  fields: InputField[];
  askedAt: string;
  approval?: boolean;
}
