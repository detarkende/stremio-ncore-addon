import { useAppForm } from '@client/components/form';
import { AddonSettingsFields } from '@client/components/form/field-groups/addon-settings-fields';
import { apiClient } from '@client/integrations/api';
import { configQueryOptions } from '@client/integrations/tanstack-query/queries/config';
import { handleHttpError } from '@client/utils/http';
import { toast } from '@heroui/react';
import {
  updateConfigSchema,
  type Configuration,
  type UpdateConfigRequest,
} from '@server/exports';
import { useMutation, useQueryClient } from '@tanstack/react-query';

export function ConfigSettingsForm({ config }: { config: Configuration }) {
  const queryClient = useQueryClient();
  const { mutateAsync } = useMutation({
    mutationFn: async (values: UpdateConfigRequest) => {
      const response = await apiClient.api.config.$put({ json: values });
      if (!response.ok) {
        await handleHttpError(response);
      }
    },
  });
  const form = useAppForm({
    defaultValues: {
      localIp: config.localIp,
      remoteUrl: config.remoteUrl ?? '',
      deleteAfterHitnrun: {
        enabled: config.deleteAfterHitnrun,
        cron: config.deleteAfterHitnrunCron,
      },
      downloadTarget: config.downloadTarget,
      torboxApiKey: '',
    },
    onSubmit: async ({ value }) => {
      try {
        await mutateAsync(value);
        toast.success('Configuration updated successfully.', {
          timeout: 5000,
        });
        await queryClient.refetchQueries(configQueryOptions);
        form.reset(value);
      } catch (error) {
        toast.danger('Failed to update configuration.', {
          description: (error as Error).message,
          timeout: 8000,
        });
      }
    },
    validators: {
      onChange: updateConfigSchema,
    },
  });

  return (
    <form.AppForm>
      <form
        // validationBehavior="native"
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          form.handleSubmit();
        }}
      >
        <AddonSettingsFields
          form={form}
          fields={{
            localIp: 'localIp',
            remoteUrl: 'remoteUrl',
            deleteAfterHitnrun: 'deleteAfterHitnrun',
            downloadTarget: 'downloadTarget',
            torboxApiKey: 'torboxApiKey',
          }}
          hasTorboxApiKey={config.hasTorboxApiKey}
        />
        <form.SubmitButton buttonMode="update" className="w-fit">
          Save settings
        </form.SubmitButton>
      </form>
    </form.AppForm>
  );
}
