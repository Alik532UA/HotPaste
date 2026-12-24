/** Частина File System Access API, якої ще немає в типах TypeScript. */

interface FileSystemHandlePermissionDescriptor {
  mode?: "read" | "readwrite";
}

interface FileSystemHandle {
  queryPermission(
    descriptor?: FileSystemHandlePermissionDescriptor,
  ): Promise<PermissionState>;
  requestPermission(
    descriptor?: FileSystemHandlePermissionDescriptor,
  ): Promise<PermissionState>;
}

interface Window {
  showDirectoryPicker(
    options?: FileSystemHandlePermissionDescriptor,
  ): Promise<FileSystemDirectoryHandle>;
  /** Журнал застосунку — щоб дістати його з консолі. */
  __logs?: unknown[];
}
