import { isValidCron } from 'cron-validator';
import cronstrue from 'cronstrue';

import { useFieldContext } from '../index';
import { TextField } from './text-field';

export function CronField() {
  const field = useFieldContext<string>();
  const description = isValidCron(field.state.value)
    ? cronstrue.toString(field.state.value, {
        logicalAndDayFields: true,
        throwExceptionOnParseError: false,
        use24HourTimeFormat: true,
      })
    : 'Enter a valid cron expression.';

  return <TextField isRequired label="Cron schedule" description={description} />;
}
