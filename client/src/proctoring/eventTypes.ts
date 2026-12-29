import catalogue from '../../../shared/eventTypes.json';

export type Severity = 'high' | 'medium' | 'low';
export type Category = keyof typeof catalogue.categories;
export type EventType = keyof typeof catalogue.types;

export interface EventTypeDef { label: string; category: Category; severity: Severity; weight: number }

export const CATEGORIES = catalogue.categories as Record<Category, string>;
export const EVENT_TYPES = catalogue.types as Record<EventType, EventTypeDef>;

export const eventLabel = (t: string) => EVENT_TYPES[t as EventType]?.label ?? t;
