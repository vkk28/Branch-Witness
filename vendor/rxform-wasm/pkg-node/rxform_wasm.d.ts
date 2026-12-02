/* tslint:disable */
/* eslint-disable */

/**
 * Convert an XLSForm workbook (.xlsx/.xls/.ods) in memory to ODK XForm XML.
 */
export function convert_xlsform_bytes(bytes: Uint8Array | number[], fallback_name: string): string;

export function rxform_version(): string;
