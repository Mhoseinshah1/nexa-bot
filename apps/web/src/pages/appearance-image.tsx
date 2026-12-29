import { useEffect, useState } from 'react';
export function fileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the selected image.'));
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== 'string')
        return reject(new Error('Could not read the selected image.'));
      const comma = result.indexOf(',');
      if (comma < 0) return reject(new Error('Could not encode the selected image.'));
      resolve(result.slice(comma + 1));
    };
    reader.readAsDataURL(file);
  });
}

function useObjectUrl(file: File | null | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!(file instanceof File)) {
      setUrl(null);
      return;
    }
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);
  return url;
}

export function DraftImage({ file, alt }: { file: File; alt: string }) {
  const url = useObjectUrl(file);
  return url === null ? null : <img alt={alt} src={url} />;
}
