export type ReaderImportErrorCode =
  | 'EMPTY_DOCUMENT'
  | 'FILE_TOO_LARGE'
  | 'INVALID_FORMAT'
  | 'DRM_PROTECTED'
  | 'ZIP_BOMB'
  | 'PATH_TRAVERSAL'
  | 'MALFORMED_ARCHIVE'
  | 'UNSAFE_CONTENT';

export class ReaderImportError extends Error {
  readonly code: ReaderImportErrorCode;

  constructor(code: ReaderImportErrorCode, message: string) {
    super(message);
    this.name = 'ReaderImportError';
    this.code = code;
  }
}
