import { notFound } from "next/navigation";
import { getMeetingOp, projectWorkspaceOp } from "@ciele/ops";
import { runPageOperation } from "@/lib/operations";
import { WorkShell, workPageContext } from "@/lib/work/work-page";
import { MeetingPage } from "@/components/work/meeting-page";

export const dynamic = "force-dynamic";

/** One Meeting of a Project, under the Project's tabs. */
export default async function ProjectMeetingPage({ params }: { params: Promise<{ projectId: string; meetingId: string }> }) {
  const { projectId, meetingId } = await params;
  const [context, detail, workspace] = await Promise.all([
    workPageContext(),
    runPageOperation(getMeetingOp, { id: meetingId }),
    runPageOperation(projectWorkspaceOp, { id: projectId }),
  ]);
  if (detail.project.id !== projectId) notFound();
  return (
    <WorkShell context={context}>
      <MeetingPage key={meetingId} detail={detail} workspace={workspace} />
    </WorkShell>
  );
}
