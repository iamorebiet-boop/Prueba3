import { SCHOOL_INFO, TIME_SLOTS } from '../data/roomGroups';
import type {
  GridDaySchedule,
  PeriodDetail,
  RoomDaySchedule,
} from '../data/roomGroups';
import {
  formatWebUntisDayHeader,
  normalizeSearchText,
} from '../utils/dateUtils';
import type { PrintJobConfig } from './PrintCenterModal';

export interface PrintSheetProps {
  config: PrintJobConfig | null;
  grids: GridDaySchedule[];
  dateIso: string;
  subjectQuery: string;
  teacherQuery: string;
}

interface PrintDocumentContentProps extends PrintSheetProps {
  isPreview?: boolean;
}

function detailMatchesTeacher(
  detail: PeriodDetail,
  normalizedTeacher: string
): boolean {
  if (!normalizedTeacher) return false;
  if (
    detail.teachers.some((t) =>
      normalizeSearchText(t).includes(normalizedTeacher)
    )
  ) {
    return true;
  }
  return (detail.teacherDetails ?? []).some(
    (t) =>
      normalizeSearchText(t.fullName).includes(normalizedTeacher) ||
      normalizeSearchText(t.code).includes(normalizedTeacher)
  );
}

function detailMatchesSubject(
  detail: PeriodDetail,
  normalizedSubject: string
): boolean {
  if (!normalizedSubject) return false;
  return (
    normalizeSearchText(detail.subject).includes(normalizedSubject) ||
    normalizeSearchText(detail.subjectAlt).includes(normalizedSubject) ||
    detail.groups.some((g) =>
      normalizeSearchText(g).includes(normalizedSubject)
    )
  );
}

function getSlotDetails(
  room: RoomDaySchedule,
  slotIndex: number
): PeriodDetail[] {
  const slot = TIME_SLOTS[slotIndex];
  return room.periods.filter(
    (p) => p.startTime < slot.endTime && p.endTime > slot.startTime
  );
}

export function PrintDocumentContent({
  config,
  grids,
  dateIso,
  subjectQuery,
  teacherQuery,
  isPreview = false,
}: PrintDocumentContentProps) {
  if (!config) return null;

  const dateHeader = formatWebUntisDayHeader(dateIso);
  const normalizedSubject = normalizeSearchText(subjectQuery);
  const normalizedTeacher = normalizeSearchText(teacherQuery);

  const renderSlotClass = (room: RoomDaySchedule, slotIdx: number): string => {
    const occupied = room.slots[slotIdx] !== 'free';
    if (!occupied) return 'timetable-slot-free';
    const details = getSlotDetails(room, slotIdx);
    const subjMatch =
      normalizedSubject.length > 0 &&
      details.some((d) => detailMatchesSubject(d, normalizedSubject));
    const teachMatch =
      normalizedTeacher.length > 0 &&
      details.some((d) => detailMatchesTeacher(d, normalizedTeacher));
    if (subjMatch) return 'timetable-slot-subject-match';
    if (teachMatch) return 'timetable-slot-teacher-match';
    return 'timetable-slot-occupied';
  };

  if (config.mode === 'grids') {
    const targetGrids = grids.filter((g) => config.gridIds.includes(g.id));
    if (targetGrids.length === 0) return null;

    const renderGridSection = (grid: GridDaySchedule, idx: number) => {
      const isLast = idx === targetGrids.length - 1;
      const useWideCol =
        grid.isSpecial || grid.rooms.some((r) => r.name.length > 13);

      return (
        <section
          key={grid.id}
          data-grid-id={grid.id}
          className={`print-sheet-section ${
            !isPreview && config.pageBreak && !isLast
              ? 'print-page-break'
              : !isLast
                ? 'mb-7'
                : ''
          }`}
        >
          <div className="mb-2 pb-1.5 border-b border-slate-400 flex items-baseline justify-between gap-4">
            <div>
              <h2 className="print-sheet-title font-bold text-slate-900">
                {SCHOOL_INFO.university} · {SCHOOL_INFO.name} (Centro{' '}
                {SCHOOL_INFO.centerCode}) — {grid.title}
              </h2>
              <p className="print-sheet-subtitle text-slate-600">
                {grid.subtitle} · {grid.rooms.length}{' '}
                {grid.isSpecial ? 'espacios' : 'aulas'} · Fuente:
                ehu.webuntis.com
              </p>
            </div>
            <div className="print-sheet-title text-right tabular-nums font-semibold text-slate-900 whitespace-nowrap">
              {dateHeader}
            </div>
          </div>

          <table className="timetable-table w-full border-collapse table-fixed">
            <thead>
              <tr className="bg-slate-50">
                <th
                  rowSpan={2}
                  className={`timetable-room-col text-left font-semibold text-slate-700 ${
                    useWideCol ? 'timetable-room-col-wide' : ''
                  }`}
                >
                  {grid.isSpecial ? 'Espacios' : 'Aulas'}
                </th>
                <th
                  colSpan={TIME_SLOTS.length}
                  className="text-center font-semibold text-slate-700 tabular-nums"
                >
                  {dateHeader}
                </th>
              </tr>
              <tr className="bg-slate-50">
                {TIME_SLOTS.map((slot) => (
                  <th
                    key={slot.index}
                    className="text-center tabular-nums leading-[1.15]"
                  >
                    <span className="block">{slot.hour}</span>
                    <span className="block">{slot.minute}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {grid.rooms.map((room) => (
                <tr key={`${grid.id}-${room.name}`}>
                  <th
                    scope="row"
                    className={`timetable-room-col text-left tabular-nums font-medium text-slate-800 whitespace-nowrap ${
                      useWideCol ? 'timetable-room-col-wide' : ''
                    }`}
                  >
                    {room.name}
                  </th>
                  {TIME_SLOTS.map((slot) => (
                    <td
                      key={slot.index}
                      className={`print-slot-cell ${renderSlotClass(
                        room,
                        slot.index
                      )}`}
                    />
                  ))}
                </tr>
              ))}
            </tbody>
          </table>

          <div className="print-sheet-subtitle mt-2 flex items-center justify-between text-slate-600">
            <div className="flex items-center gap-4">
              {normalizedSubject && (
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block w-3.5 h-3 border border-emerald-700 timetable-slot-subject-match" />
                  Asignatura: {subjectQuery}
                </span>
              )}
              {normalizedTeacher && (
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block w-3.5 h-3 border border-blue-700 timetable-slot-teacher-match" />
                  Profesorado: {teacherQuery}
                </span>
              )}
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block w-3.5 h-3 border border-red-700 timetable-slot-occupied" />
                Franja ocupada
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block w-3.5 h-3 bg-white border border-slate-400" />
                Franja libre
              </span>
            </div>
            <span className="tabular-nums">
              Horario 08:00–21:00 · Centro {SCHOOL_INFO.centerCode}
            </span>
          </div>
        </section>
      );
    };

    if (isPreview) {
      if (config.pageBreak) {
        return (
          <div className="space-y-6">
            {targetGrids.map((grid, idx) => (
              <div key={grid.id} className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] font-medium text-slate-500 px-1 tabular-nums">
                  <span>
                    Página {idx + 1} de {targetGrids.length} · {grid.title}
                  </span>
                  <span>A4 horizontal</span>
                </div>
                <div className="print-preview-paper">
                  {renderGridSection(grid, idx)}
                </div>
              </div>
            ))}
          </div>
        );
      }

      return (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-500 px-1 tabular-nums">
            <span>
              Vista continua · {targetGrids.length}{' '}
              {targetGrids.length === 1 ? 'bloque' : 'bloques'} sin salto de
              página
            </span>
            <span>A4 horizontal</span>
          </div>
          <div className="print-preview-paper">
            {targetGrids.map((grid, idx) => renderGridSection(grid, idx))}
          </div>
        </div>
      );
    }

    return <>{targetGrids.map((grid, idx) => renderGridSection(grid, idx))}</>;
  }

  // Custom Summary Mode: Unified Timetable Quadrant of Selected Rooms
  const nameSet = new Set(config.roomNames);
  const seenNames = new Set<string>();
  const selectedEntries: Array<{ gridName: string; room: RoomDaySchedule }> =
    [];
  let hasWideRoom = false;

  for (const g of grids) {
    for (const r of g.rooms) {
      if (nameSet.has(r.name) && !seenNames.has(r.name)) {
        seenNames.add(r.name);
        selectedEntries.push({ gridName: g.shortLabel, room: r });
        if (g.isSpecial || r.name.length > 13) hasWideRoom = true;
      }
    }
  }

  if (selectedEntries.length === 0) return null;

  const totalOccupiedSlots = selectedEntries.reduce(
    (acc, item) => acc + item.room.occupiedSlotsCount,
    0
  );
  const totalPossibleSlots = selectedEntries.length * TIME_SLOTS.length;
  const avgPct =
    totalPossibleSlots > 0
      ? Math.round((totalOccupiedSlots / totalPossibleSlots) * 100)
      : 0;

  const summarySection = (
    <section className="print-sheet-section">
      <div className="mb-2.5 pb-1.5 border-b border-slate-400 flex items-baseline justify-between gap-4">
        <div>
          <h2 className="print-sheet-title font-bold text-slate-900">
            {SCHOOL_INFO.university} · {SCHOOL_INFO.name} (Centro{' '}
            {SCHOOL_INFO.centerCode}) — Sumario de Aulas Seleccionadas
          </h2>
          <p className="print-sheet-subtitle text-slate-600">
            {selectedEntries.length}{' '}
            {selectedEntries.length === 1
              ? 'aula seleccionada'
              : 'aulas seleccionadas'}{' '}
            · {totalOccupiedSlots} franjas ocupadas ({avgPct}% ocupación media)
            · Fuente: ehu.webuntis.com
          </p>
        </div>
        <div className="print-sheet-title text-right tabular-nums font-semibold text-slate-900 whitespace-nowrap">
          {dateHeader}
        </div>
      </div>

      {/* Unified Custom Matrix */}
      <table className="timetable-table w-full border-collapse table-fixed">
        <thead>
          <tr className="bg-slate-50">
            <th
              rowSpan={2}
              className={`timetable-room-col text-left font-semibold text-slate-700 ${
                hasWideRoom ? 'timetable-room-col-wide' : ''
              }`}
            >
              Aula / Bloque
            </th>
            <th
              colSpan={TIME_SLOTS.length}
              className="text-center font-semibold text-slate-700 tabular-nums"
            >
              {dateHeader}
            </th>
          </tr>
          <tr className="bg-slate-50">
            {TIME_SLOTS.map((slot) => (
              <th
                key={slot.index}
                className="text-center tabular-nums leading-[1.15]"
              >
                <span className="block">{slot.hour}</span>
                <span className="block">{slot.minute}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {selectedEntries.map(({ gridName, room }) => (
            <tr key={room.name}>
              <th
                scope="row"
                className={`timetable-room-col text-left tabular-nums font-medium text-slate-800 whitespace-nowrap ${
                  hasWideRoom ? 'timetable-room-col-wide' : ''
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="truncate">{room.name}</span>
                  <span className="text-[0.8em] text-slate-500 font-normal shrink-0">
                    {gridName}
                  </span>
                </div>
              </th>
              {TIME_SLOTS.map((slot) => (
                <td
                  key={slot.index}
                  className={`print-slot-cell ${renderSlotClass(
                    room,
                    slot.index
                  )}`}
                />
              ))}
            </tr>
          ))}
        </tbody>
      </table>

      <div className="print-sheet-subtitle mt-2 flex items-center justify-between text-slate-600">
        <div className="flex items-center gap-4">
          {normalizedSubject && (
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block w-3.5 h-3 border border-emerald-700 timetable-slot-subject-match" />
              Asignatura: {subjectQuery}
            </span>
          )}
          {normalizedTeacher && (
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block w-3.5 h-3 border border-blue-700 timetable-slot-teacher-match" />
              Profesorado: {teacherQuery}
            </span>
          )}
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block w-3.5 h-3 border border-red-700 timetable-slot-occupied" />
            Franja ocupada
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block w-3.5 h-3 bg-white border border-slate-400" />
            Franja libre
          </span>
        </div>
        <span className="tabular-nums">
          Cuadrante personalizado · Centro {SCHOOL_INFO.centerCode}
        </span>
      </div>
    </section>
  );

  if (isPreview) {
    return (
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-[11px] font-medium text-slate-500 px-1 tabular-nums">
          <span>
            Cuadrante de aulas seleccionadas · {selectedEntries.length}{' '}
            {selectedEntries.length === 1 ? 'aula' : 'aulas'}
          </span>
          <span>A4 horizontal</span>
        </div>
        <div className="print-preview-paper">{summarySection}</div>
      </div>
    );
  }

  return summarySection;
}

export function PrintSheet(props: PrintSheetProps) {
  if (!props.config) return null;
  return (
    <div className="print-sheet-root hidden">
      <PrintDocumentContent {...props} isPreview={false} />
    </div>
  );
}
