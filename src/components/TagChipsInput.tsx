import {KeyboardEvent, useState} from 'react';
import {X} from 'lucide-react';
import {mergePendingTags} from '../utils/uploadFormCopyAll';

interface TagChipsInputProps {
  id?: string;
  tags: string[];
  onChange: (nextTags: string[]) => void;
  pendingText?: string;
  onPendingTextChange?: (nextText: string) => void;
  placeholder?: string;
  ariaLabel?: string;
}

export function TagChipsInput({
  id,
  tags,
  onChange,
  pendingText,
  onPendingTextChange,
  placeholder = 'Type tag and press Enter or comma',
  ariaLabel = 'Tags input',
}: TagChipsInputProps) {
  const [internalText, setInternalText] = useState('');
  const draftText = pendingText !== undefined ? pendingText : internalText;
  const setDraftText = onPendingTextChange ?? setInternalText;

  const commitDraft = (raw: string) => {
    if (!raw.trim()) {
      setDraftText('');
      return;
    }
    const merged = mergePendingTags(tags, raw);
    onChange(merged);
    setDraftText('');
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      commitDraft(draftText);
    } else if (e.key === 'Backspace' && !draftText && tags.length > 0) {
      onChange(tags.slice(0, -1));
    }
  };

  const handleTextChange = (val: string) => {
    if (val.includes(',')) {
      const parts = val.split(',');
      const trailing = parts.pop() ?? '';
      const toCommit = parts.join(',');
      if (toCommit.trim()) {
        onChange(mergePendingTags(tags, toCommit));
      }
      setDraftText(trailing.trimStart());
      return;
    }
    setDraftText(val);
  };

  const removeTagAt = (indexToRemove: number) => {
    onChange(tags.filter((_, idx) => idx !== indexToRemove));
  };

  return (
    <div className="upload-studio-input flex min-h-9 w-full flex-wrap items-center gap-1.5 rounded-lg px-2 py-1.5">
      {tags.map((tag, index) => (
        <span
          key={`${tag}-${index}`}
          className="inline-flex items-center gap-1 rounded-md border border-cyan-400/40 bg-[#1B144A] px-2 py-0.5 text-xs font-medium text-slate-100"
        >
          <span>{tag}</span>
          <button
            type="button"
            onClick={() => removeTagAt(index)}
            aria-label={`Remove tag ${tag}`}
            className="text-slate-300 hover:text-white cursor-pointer"
          >
            <X className="h-3 w-3" aria-hidden="true" />
          </button>
        </span>
      ))}
      <input
        id={id}
        type="text"
        value={draftText}
        aria-label={ariaLabel}
        onChange={(e) => handleTextChange(e.target.value)}
        onKeyDown={handleKeyDown}
        onBlur={() => commitDraft(draftText)}
        placeholder={tags.length === 0 ? placeholder : 'Add tag...'}
        className="min-w-[110px] flex-1 bg-transparent text-xs text-white placeholder:text-slate-400 focus:outline-none sm:text-sm"
      />
    </div>
  );
}
