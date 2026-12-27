/** V8's value serializer as the file the first `v8.Serializer` or `Deserializer` made reads (ADR-0640). */
import { ValueDeserializer } from './deserializer.ts';
import { ValueSerializer } from './serializer.ts';
import { takeOurs } from './wire.ts';

export const codec = { ValueSerializer, ValueDeserializer, takeOurs };
