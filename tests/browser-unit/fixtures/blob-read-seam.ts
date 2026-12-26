/**
 * The disk's bytes at the browser's boundary: `blobRead.arrayBuffer = …` replaces what every
 * `Blob.prototype.arrayBuffer` does. Import it first: `@riftydev/vfs` takes the method at load.
 */
export const blobRead = { arrayBuffer: Blob.prototype.arrayBuffer };

Blob.prototype.arrayBuffer = function () {
  return blobRead.arrayBuffer.call(this);
};
