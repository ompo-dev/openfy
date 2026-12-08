export type Mode='off'|'read'|'write'|'full';
export type Policy=Record<string,Mode>;
export const sections: {id:string;label:string;prefixes:string[]}[];
export function sectionOf(name:string):string|undefined;
export function normalizePolicy(value:unknown):Policy;
export function allowed(name:string,policy:Policy):boolean;
export function defaultPolicy():Policy;
