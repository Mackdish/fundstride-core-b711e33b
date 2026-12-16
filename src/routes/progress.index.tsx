import { createFileRoute } from "@tanstack/react-router";
import { Activity } from "lucide-react";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { PageHeader } from "@/components/PageHeader";

export const Route = createFileRoute("/progress/")({
  component: () => (
    <ProtectedRoute>
      <ProgressTemporarilyUnavailable />
    </ProtectedRoute>
  ),
});

function ProgressTemporarilyUnavailable() {
  return (
    <>
      <PageHeader
        title="Construction progress"
        description="This module is temporarily unavailable."
      />
      <div className="rounded-xl border border-slate-200 bg-white p-8 text-center">
        <Activity className="mx-auto h-9 w-9 text-slate-400" />
        <h2 className="mt-3 font-semibold text-slate-900">Temporarily disabled</h2>
        <p className="mx-auto mt-2 max-w-lg text-sm text-slate-500">
          Construction progress tracking and customer-facing progress reports are currently paused.
          Project records, documents, financing milestones, and other modules remain available.
        </p>
      </div>
    </>
  );
}
