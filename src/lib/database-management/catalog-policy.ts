// Browser-safe shape. Authoritative policy and physical identity checks live in the owner-local coordinator.
export type DatabaseState='active'|'restored'|'retired'|'restoring'|'deleting';
export type DatabaseDescriptor={id:string;label:string;revision:number;state:DatabaseState;managed:boolean;retentionHold:boolean};
export type DatabaseCatalog={revision:number;activeDatabaseId:string;entries:readonly DatabaseDescriptor[]};
