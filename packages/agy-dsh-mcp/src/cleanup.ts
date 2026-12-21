import { deleteRuns, type DeleteRunsRequest, type DeleteRunsResult } from '@agy-dsh-collab/shared';

export async function performManualCleanup(
  request: DeleteRunsRequest,
  collabHome?: string,
  onDeletedTasks?: (taskIds: string[]) => void,
): Promise<DeleteRunsResult> {
  const result = await deleteRuns(request, collabHome);
  if (result.deletedTaskIds.length > 0) {
    onDeletedTasks?.(result.deletedTaskIds);
  }
  return result;
}
