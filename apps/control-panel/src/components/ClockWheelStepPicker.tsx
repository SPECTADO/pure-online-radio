import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  PODCAST_SELECTION_LABELS,
  type CategoryDTO,
  type MediaKind,
  type PodcastDTO,
  type PodcastEpisodeSelection,
  type SelectionStrategy,
} from "@spectado/shared-types";
import { rowActionButton, rowActionButtonDanger } from "../lib/buttonStyles";
import { newId } from "../lib/id";

/** Client-side only -- `key` is a stable id for dnd-kit/list rendering, never sent to the
 * API (the wire order is derived from array position, same convention as
 * ScheduleItemPicker's items). */
export interface EditableStep {
  key: string;
  mediaKind: MediaKind;
  selectionStrategy: SelectionStrategy;
  categoryId: string | null;
  tag: string;
  /** PODCAST steps only (reset to null / "LATEST" / false whenever the kind is something else). */
  podcastId: string | null;
  podcastSelection: PodcastEpisodeSelection;
  skipIfAlreadyPlayed: boolean;
}

const PODCAST_SELECTIONS = Object.keys(PODCAST_SELECTION_LABELS) as PodcastEpisodeSelection[];

/** Changing a step's kind: away from PODCAST clears the podcast fields, to PODCAST clears category/tag (which a
 * podcast step must not carry). */
export function changeStepKind(mediaKind: MediaKind): Partial<EditableStep> {
  if (mediaKind === "PODCAST") return { mediaKind, categoryId: null, tag: "" };
  return { mediaKind, podcastId: null, podcastSelection: "LATEST", skipIfAlreadyPlayed: false };
}

const selectClass =
  "rounded-md border border-slate-300 px-2 py-1 text-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500";

export function ClockWheelStepPicker({
  steps,
  categories,
  podcasts,
  onChange,
}: {
  steps: EditableStep[];
  categories: CategoryDTO[];
  podcasts: PodcastDTO[];
  onChange: (steps: EditableStep[]) => void;
}) {
  function addStep() {
    onChange([
      ...steps,
      {
        key: newId(),
        mediaKind: "SONG",
        selectionStrategy: "RANDOM",
        categoryId: null,
        tag: "",
        podcastId: null,
        podcastSelection: "LATEST",
        skipIfAlreadyPlayed: false,
      },
    ]);
  }

  function updateStep(key: string, patch: Partial<EditableStep>) {
    onChange(steps.map((step) => (step.key === key ? { ...step, ...patch } : step)));
  }

  function removeStep(key: string) {
    onChange(steps.filter((step) => step.key !== key));
  }

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = steps.findIndex((step) => step.key === active.id);
    const newIndex = steps.findIndex((step) => step.key === over.id);
    if (oldIndex === -1 || newIndex === -1) return;
    onChange(arrayMove(steps, oldIndex, newIndex));
  }

  return (
    <div className="flex flex-col gap-3">
      {steps.length === 0 ? (
        <p className="text-sm text-slate-500">No rotation steps yet -- add one below.</p>
      ) : (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
          <SortableContext items={steps.map((step) => step.key)} strategy={verticalListSortingStrategy}>
            <ul className="flex flex-col gap-2">
              {steps.map((step, index) => (
                <StepRow
                  key={step.key}
                  index={index}
                  step={step}
                  categories={categories}
                  podcasts={podcasts}
                  onChange={(patch) => updateStep(step.key, patch)}
                  onRemove={() => removeStep(step.key)}
                />
              ))}
            </ul>
          </SortableContext>
        </DndContext>
      )}

      <button type="button" onClick={addStep} className={`self-start ${rowActionButton}`}>
        + Add step
      </button>
    </div>
  );
}

function StepRow({
  index,
  step,
  categories,
  podcasts,
  onChange,
  onRemove,
}: {
  index: number;
  step: EditableStep;
  categories: CategoryDTO[];
  podcasts: PodcastDTO[];
  onChange: (patch: Partial<EditableStep>) => void;
  onRemove: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: step.key });

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`flex flex-wrap items-center gap-2 rounded-md border border-slate-200 bg-white p-2 ${
        isDragging ? "relative z-10 opacity-50" : ""
      }`}
    >
      {/* Drag handle is the only part with the sortable listeners, so every form control
          below stays independently clickable. */}
      <span
        {...attributes}
        {...listeners}
        aria-hidden="true"
        className="flex shrink-0 cursor-grab touch-none select-none items-center gap-1 text-slate-300 active:cursor-grabbing"
      >
        ⠿<span className="text-xs text-slate-400">{index + 1}.</span>
      </span>

      <select
        value={step.mediaKind}
        onChange={(e) => onChange(changeStepKind(e.target.value as MediaKind))}
        className={selectClass}
      >
        <option value="SONG">Song</option>
        <option value="JINGLE">Jingle</option>
        <option value="AD">Ad</option>
        <option value="PODCAST">Podcast</option>
      </select>

      {step.mediaKind === "PODCAST" ? (
        <PodcastStepFields step={step} podcasts={podcasts} onChange={onChange} />
      ) : (
        <>
          <select
            value={step.categoryId ?? ""}
            onChange={(e) => onChange({ categoryId: e.target.value || null })}
            className={selectClass}
          >
            <option value="">All categories</option>
            {categories.map((category) => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
          </select>

          <input
            type="text"
            value={step.tag}
            onChange={(e) => onChange({ tag: e.target.value })}
            placeholder="tag (optional)"
            className={`w-28 ${selectClass}`}
          />

          <select
            value={step.selectionStrategy}
            onChange={(e) => onChange({ selectionStrategy: e.target.value as EditableStep["selectionStrategy"] })}
            className={selectClass}
          >
            <option value="RANDOM">Random</option>
            <option value="LEAST_RECENTLY_PLAYED">Least recently played</option>
            <option value="WEIGHTED_RECENCY">Weighted (favor stale tracks)</option>
          </select>
        </>
      )}

      <button type="button" onClick={onRemove} className={`ml-auto ${rowActionButtonDanger}`}>
        Remove
      </button>
    </li>
  );
}

function PodcastStepFields({
  step,
  podcasts,
  onChange,
}: {
  step: EditableStep;
  podcasts: PodcastDTO[];
  onChange: (patch: Partial<EditableStep>) => void;
}) {
  // Active podcasts, plus the currently selected one even when it has been deactivated (the step then just skips).
  const options = podcasts.filter((p) => p.isActive || p.id === step.podcastId);
  const selectedMissing = step.podcastId !== null && !podcasts.some((p) => p.id === step.podcastId);

  return (
    <>
      <select
        value={step.podcastId ?? ""}
        onChange={(e) => onChange({ podcastId: e.target.value || null })}
        className={`max-w-[14rem] ${selectClass}`}
        aria-label="Podcast"
      >
        <option value="">Choose a podcast…</option>
        {selectedMissing && <option value={step.podcastId!}>(unknown podcast)</option>}
        {options.map((p) => (
          <option key={p.id} value={p.id}>
            {p.title}
            {p.isActive ? "" : " (inactive)"}
          </option>
        ))}
      </select>

      <select
        value={step.podcastSelection}
        onChange={(e) => onChange({ podcastSelection: e.target.value as PodcastEpisodeSelection })}
        className={selectClass}
        aria-label="Episode"
      >
        {PODCAST_SELECTIONS.map((selection) => (
          <option key={selection} value={selection}>
            {PODCAST_SELECTION_LABELS[selection]}
          </option>
        ))}
      </select>

      <label className="flex items-center gap-1.5 text-xs text-slate-600">
        <input
          type="checkbox"
          checked={step.skipIfAlreadyPlayed}
          onChange={(e) => onChange({ skipIfAlreadyPlayed: e.target.checked })}
        />
        Skip if already played
      </label>
    </>
  );
}
