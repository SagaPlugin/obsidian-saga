import { buildIdentityProperty, inspectIdentityProperty } from '../../shared/identity-property';

export const EVENT_ID_PROPERTY = 'saga-timeline-event-id';
export const inspectEventId = (content: string) => inspectIdentityProperty(content, EVENT_ID_PROPERTY, 'event');
export const buildEventIdEdit = (content: string, id: string, checked = true) => buildIdentityProperty(content, id, EVENT_ID_PROPERTY, 'event', checked);
