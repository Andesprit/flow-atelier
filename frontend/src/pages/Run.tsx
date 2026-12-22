import { useParams, useSearchParams } from "react-router-dom";
import { RunDetails } from "@/features/run/RunDetails";

export { defaultTask } from "@/features/run/RunDetails";

export default function RunPage() {
  const { flowId = "" } = useParams();
  const [params, setParams] = useSearchParams();
  return (
    <RunDetails
      flowId={flowId}
      asked={params.get("task") ?? undefined}
      onTask={(task) => setParams({ task }, { replace: true })}
    />
  );
}
