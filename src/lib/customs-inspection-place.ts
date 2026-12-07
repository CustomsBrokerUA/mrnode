/** Compose the archive's split A-designated location without guessing other types. */
export function customsInspectionPlace(place:string, destination:string):string {
    const prefix=place.trim(), code=destination.trim().replace(/^-+/,'');
    return /^[AА]-?$/iu.test(prefix)&&/^\d+(?:-\d+)+$/.test(code)
        ? `${prefix.replace(/-$/,'')}-${code}` : prefix;
}
