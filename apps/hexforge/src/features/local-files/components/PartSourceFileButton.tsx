import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Usb } from 'lucide-react';
import type { LocalProjectFile } from '@study-centre/contracts/helper';
import type { Part, Project } from '@/api/projectTypes';
import { useFeedback } from '@/shared/context/FeedbackProvider';
import { Button } from '@/shared/ui/Button';
import { useLocalHelper } from '@/features/local-files/context/LocalHelperContext';
import { findLinkedLocalFile, sourceFileName } from '@/features/local-files/model/sourceFileLink';
import { getAvailableProjectFiles } from '@/features/local-files/actions/projectLocalFileAvailability';
import {
  getExpectedWorkflowFolder,
  projectExpectsTbc,
} from '@/features/local-files/actions/projectFolderWorkflow';

export const PartSourceFileButton = ({
  part,
  project,
  className = '',
}: {
  part: Part;
  project: Project;
  className?: string;
}) => {
  const { state, client } = useLocalHelper();
  const { notify } = useFeedback();
  const [copying, setCopying] = useState(false);
  const [availableFile, setAvailableFile] = useState<LocalProjectFile | null>(null);
  const projectRef = useRef(project);
  projectRef.current = project;
  const descriptorKey = `${project.id}:${project.priorityNumber}:${project.studentName}:${project.studentNumber}:${getExpectedWorkflowFolder(project)}:${projectExpectsTbc(project)}`;

  const refreshAvailability = useCallback(
    async (force = false) => {
      if (state !== 'connected' || !part.sourceFilePath) {
        setAvailableFile(null);
        return;
      }
      try {
        const files = await getAvailableProjectFiles(projectRef.current, client, force);
        const file = findLinkedLocalFile(part.sourceFilePath, files);
        setAvailableFile(file?.group === 'print_ready' ? file : null);
      } catch {
        setAvailableFile(null);
      }
    },
    [client, descriptorKey, part.sourceFilePath, state],
  );

  useEffect(() => {
    void refreshAvailability(false);
    const onFocus = () => void refreshAvailability(true);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refreshAvailability]);

  if (!part.sourceFilePath || !availableFile) return null;

  const filename = sourceFileName(part.sourceFilePath);
  const copyToPrinter = async () => {
    setCopying(true);
    try {
      const files = await getAvailableProjectFiles(project, client, true);
      const file = findLinkedLocalFile(part.sourceFilePath as string, files);
      if (!file || file.group !== 'print_ready') {
        setAvailableFile(null);
        throw new Error(`${filename} is no longer available in the project folder.`);
      }

      let operation = await client.startCopy(file.fileId);
      const deadline = Date.now() + 5 * 60_000;
      while (['awaiting_destination', 'copying'].includes(operation.status) && Date.now() < deadline) {
        await new Promise((resolve) => window.setTimeout(resolve, 600));
        operation = await client.getCopyOperation(operation.operationId);
      }
      if (operation.status === 'completed') {
        notify({
          title: 'Copied to destination',
          message: `${filename} was copied and verified.`,
          tone: 'success',
        });
      } else if (operation.status === 'cancelled') {
        notify({ title: 'Copy cancelled', message: `${filename} was not copied.`, tone: 'info' });
      } else {
        throw new Error(operation.error || 'The copy could not be completed.');
      }
    } catch (error) {
      notify({
        title: 'Copy failed',
        message: error instanceof Error ? error.message : 'The linked file could not be copied.',
        tone: 'error',
      });
      await refreshAvailability(true);
    } finally {
      setCopying(false);
    }
  };

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className={`h-8 w-10 shrink-0 p-0 ${className}`}
      disabled={copying}
      onClick={() => void copyToPrinter()}
      aria-label={`Copy ${filename} to printer media`}
      title={`Copy ${filename} to printer media`}
    >
      {copying ? <Loader2 size={14} className="animate-spin" /> : <Usb size={14} />}
    </Button>
  );
};
