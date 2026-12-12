import type { DownloadTarget } from '@server/exports';

import { withFieldGroup } from '../index';

const downloadTargetOptions: { label: string; value: DownloadTarget }[] = [
  { label: 'Local (this server)', value: 'local' },
  { label: 'TorBox', value: 'torbox' },
];

export const AddonSettingsFields = withFieldGroup({
  defaultValues: {
    localIp: '',
    remoteUrl: '',
    deleteAfterHitnrun: {
      enabled: true,
      cron: '0 2 * * *',
    },
    downloadTarget: 'local' as DownloadTarget,
    torboxApiKey: '',
  },
  props: {} as { hasTorboxApiKey?: boolean },
  render: function AddonSettingsFields({ group, hasTorboxApiKey }) {
    return (
      <div className="grid gap-4 grid-cols-1 md:grid-cols-2">
        <group.AppField name="localIp">
          {(field) => (
            <field.TextField
              isRequired
              label="Local IP address"
              description="Enter the local IP address of the addon"
            />
          )}
        </group.AppField>
        <group.AppField name="remoteUrl">
          {(field) => <field.TextField label="Remote URL (optional)" />}
        </group.AppField>
        <group.AppField name="deleteAfterHitnrun.enabled">
          {(field) => (
            <field.CheckboxField>
              Enable delete after hit&apos;n&apos;run
            </field.CheckboxField>
          )}
        </group.AppField>
        <group.Subscribe selector={(state) => state.values.deleteAfterHitnrun.enabled}>
          {(enabled) =>
            enabled ? (
              <group.AppField name="deleteAfterHitnrun.cron">
                {(field) => <field.TextField isRequired label="Cron schedule" />}
              </group.AppField>
            ) : null
          }
        </group.Subscribe>
        <group.AppField name="downloadTarget">
          {(field) => (
            <field.SelectField
              isRequired
              label="Download target"
              options={downloadTargetOptions}
            />
          )}
        </group.AppField>
        <group.Subscribe selector={(state) => state.values.downloadTarget}>
          {(downloadTarget) =>
            downloadTarget === 'torbox' ? (
              <group.AppField name="torboxApiKey">
                {(field) => (
                  <field.TextField
                    isRequired={!hasTorboxApiKey}
                    type="password"
                    label="TorBox API key"
                    description={
                      hasTorboxApiKey
                        ? 'A key is saved. Leave empty to keep it.'
                        : 'Find it at torbox.app/settings.'
                    }
                  />
                )}
              </group.AppField>
            ) : null
          }
        </group.Subscribe>
      </div>
    );
  },
});
