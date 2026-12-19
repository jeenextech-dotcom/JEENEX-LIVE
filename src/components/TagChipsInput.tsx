import {KeyboardEvent, useRef, useState} from 'react';
import {Plus, X} from 'lucide-react';
import {mergePendingTags} from '../utils/uploadFormCopyAll';

interface TagChipsInputProps {
  id?: string;
  tags: string[];
  onChange: (nextTags: string[]) => void;
  pendingText?: string;
  onPendingTextChange?: (nextText: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  variant?: 'light' | 'darkMockup';
}

export function TagChipsInput({
  id,
  tags,
  onChange,
  pendingText,
  onPendingTextChange,
  placeholder = 'Type tag and press Enter or comma',
  ariaLabel = 'Tags input',
  variant = 'light',
}: TagChipsInputProps) {
  const [internalText, setInternalText] = useState('');
  const [isAddingTag, setIsAddingTag] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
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
    } else if (e.key === 'Escape' && variant === 'darkMockup') {
      setDraftText('');
      setIsAddingTag(false);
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

  if (variant === 'darkMockup') {
    const showInput = isAddingTag || Boolean(draftText);
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        {tags.map((tag, index) => (
          <span
            key={`${tag}-${index}`}
            className="inline-flex h-6.5 items-center gap-1 rounded-full bg-white px-2.5 text-[11px] font-bold text-[#0A162E] shadow-sm"
          >
            <span className="max-w-[120px] truncate">{tag}</span>
            <button
              type="button"
              onClick={() => removeTagAt(index)}
              aria-label={`Remove tag ${tag}`}
              className="flex h-3.5 w-3.5 items-center justify-center rounded-full text-slate-600 hover:bg-orange-100 hover:text-[#FF6A00] cursor-pointer"
            >
              <X className="h-2.5 w-2.5 stroke-[2.6]" aria-hidden="true" />
            </button>
          </span>
        ))}

        {showInput ? (
          <div className="inline-flex h-6.5 items-center gap-1 rounded-full border border-[#FF8C1A] bg-white px-2 shadow-[0_0_10px_rgba(255,106,0,0.3)]">
            <input
              ref={inputRef}
              id={id}
              type="text"
              autoFocus
              value={draftText}
              aria-label={ariaLabel}
              onChange={(e) => handleTextChange(e.target.value)}
              onKeyDown={handleKeyDown}
              onBlur={() => {
                commitDraft(draftText);
                setIsAddingTag(false);
              }}
              placeholder={placeholder}
              className="w-24 bg-transparent text-[11px] font-semibold text-[#0A162E] placeholder:text-slate-400 focus:outline-none sm:w-28"
            />
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                commitDraft(draftText);
                setIsAddingTag(false);
              }}
              aria-label="Confirm add tag"
              className="text-[#FF6A00] hover:text-[#C2410C] cursor-pointer"
            >
              <Plus className="h-3 w-3 stroke-[3]" aria-hidden="true" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            id={id}
            aria-label={ariaLabel}
            onClick={() => {
              setIsAddingTag(true);
              window.requestAnimationFrame(() => inputRef.current?.focus());
            }}
            className="publish-mock-add-tag-btn inline-flex h-6.5 shrink-0 items-center gap-1 rounded-full px-2.5 text-[11px] font-bold whitespace-nowrap cursor-pointer"
          >
            <Plus className="h-3 w-3 stroke-[3]" aria-hidden="true" />
            <span>Add Tag</span>
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="upload-studio-input flex min-h-10 w-full flex-wrap items-center gap-1.5 rounded-xl px-2.5 py-1.5">
      {tags.map((tag, index) => (
        <span
          key={`${tag}-${index}`}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-[#0A162E]"
        >
          <span>{tag}</span>
          <button
            type="button"
            onClick={() => removeTagAt(index)}
            aria-label={`Remove tag ${tag}`}
            className="text-slate-500 hover:text-[#FF6A00] cursor-pointer"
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
        className="min-w-[110px] flex-1 bg-transparent text-xs text-[#0F172A] placeholder:text-slate-400 focus:outline-none sm:text-sm"
      />
    </div>
  );
}
