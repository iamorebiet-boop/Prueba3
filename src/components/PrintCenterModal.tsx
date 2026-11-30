import {
  CheckSquare,
  Eye,
  FileSpreadsheet,
  Layers,
  Printer,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Square,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { GridDaySchedule, RoomGroupId } from '../data/roomGroups';
import {
  formatWebUntisDayHeader,
  normalizeSearchText,
} from '../utils/dateUtils';
import {
  DEFAULT_PRINT_STYLE_OPTIONS,
  PRINT_FONT_OPTIONS,
  getFontOption,
  type PrintStyleOptions,
} from '../utils/printOptions';
import { PrintDocumentContent } from './PrintSheet';

export type PrintJobConfig =
  | {
      mode: 'grids';
      gridIds: RoomGroupId[];
      pageBreak: boolean;
    }
  | {
      mode: 'custom-summary';
      roomNames: string[];
    };

export type PrintModalTab = 'grids' | 'summary' | 'style';

interface PrintCenterModalProps {
  isOpen: boolean;
  onClose: () => void;
  grids: GridDaySchedule[];
  dateIso: string;
  initialTab?: PrintModalTab;
  styleOptions: PrintStyleOptions;
  onStyleOptionsChange: (next: PrintStyleOptions) => void;
  subjectQuery?: string;
  teacherQuery?: string;
  onExecutePrint: (config: PrintJobConfig) => void;
}

const FONT_SIZE_PRESETS = [
  { label: 'Pequeña', value: 8 },
  { label: 'Normal', value: 9.5 },
  { label: 'Grande', value: 11.5 },
  { label: 'Muy grande', value: 13 },
] as const;

const CELL_HEIGHT_PRESETS = [
  { label: 'Compacto', value: 16 },
  { label: 'Estándar', value: 22 },
  { label: 'Amplio', value: 30 },
  { label: 'Extra grande', value: 38 },
] as const;

type PreviewZoom = '65' | '80' | '100' | '120';

const PREVIEW_ZOOM_OPTIONS: ReadonlyArray<{
  id: PreviewZoom;
  label: string;
  className: string;
}> = [
  { id: '65', label: '65%', className: 'print-preview-zoom-65' },
  { id: '80', label: '80%', className: 'print-preview-zoom-80' },
  { id: '100', label: '100%', className: 'print-preview-zoom-100' },
  { id: '120', label: '120%', className: 'print-preview-zoom-120' },
];

export function PrintCenterModal({
  isOpen,
  onClose,
  grids,
  dateIso,
  initialTab = 'grids',
  styleOptions,
  onStyleOptionsChange,
  subjectQuery = '',
  teacherQuery = '',
  onExecutePrint,
}: PrintCenterModalProps) {
  const [activeTab, setActiveTab] = useState<PrintModalTab>(initialTab);
  const [lastContentTab, setLastContentTab] = useState<'grids' | 'summary'>(
    initialTab === 'summary' ? 'summary' : 'grids'
  );
  const [selectedGrids, setSelectedGrids] = useState<RoomGroupId[]>(() =>
    grids.map((g) => g.id)
  );
  const [pageBreak, setPageBreak] = useState(true);
  const [previewZoom, setPreviewZoom] = useState<PreviewZoom>('65');
  const [previewGridFilter, setPreviewGridFilter] = useState<
    RoomGroupId | 'ALL_SELECTED'
  >('ALL_SELECTED');
  const [selectedRooms, setSelectedRooms] = useState<Set<string>>(
    () => new Set<string>()
  );
  const [roomSearch, setRoomSearch] = useState('');

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
      if (initialTab === 'grids' || initialTab === 'summary') {
        setLastContentTab(initialTab);
      }
    }
  }, [isOpen, initialTab]);

  // Close on Escape key
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const allUniqueRoomNames = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const g of grids) {
      for (const r of g.rooms) {
        if (!seen.has(r.name)) {
          seen.add(r.name);
          list.push(r.name);
        }
      }
    }
    return list;
  }, [grids]);

  const normalizedRoomSearch = useMemo(
    () => normalizeSearchText(roomSearch),
    [roomSearch]
  );

  const filteredModalGrids = useMemo(() => {
    if (!normalizedRoomSearch) return grids;
    return grids
      .map((g) => ({
        ...g,
        rooms: g.rooms.filter(
          (r) =>
            normalizeSearchText(r.name).includes(normalizedRoomSearch) ||
            normalizeSearchText(r.longName).includes(normalizedRoomSearch) ||
            normalizeSearchText(g.title).includes(normalizedRoomSearch)
        ),
      }))
      .filter((g) => g.rooms.length > 0);
  }, [grids, normalizedRoomSearch]);

  const orderedSelectedGridIds = useMemo(
    () =>
      grids.map((g) => g.id).filter((id) => selectedGrids.includes(id)),
    [grids, selectedGrids]
  );

  const orderedSelectedRoomNames = useMemo(
    () => allUniqueRoomNames.filter((n) => selectedRooms.has(n)),
    [allUniqueRoomNames, selectedRooms]
  );

  // Reset single-block preview filter if that block is unchecked
  useEffect(() => {
    if (
      previewGridFilter !== 'ALL_SELECTED' &&
      !orderedSelectedGridIds.includes(previewGridFilter)
    ) {
      setPreviewGridFilter('ALL_SELECTED');
    }
  }, [orderedSelectedGridIds, previewGridFilter]);

  // Exact PrintJobConfig representing the currently selected print zone
  const previewConfig = useMemo<PrintJobConfig | null>(() => {
    if (lastContentTab === 'grids') {
      const gridIds =
        previewGridFilter !== 'ALL_SELECTED' &&
        orderedSelectedGridIds.includes(previewGridFilter)
          ? [previewGridFilter]
          : orderedSelectedGridIds;
      if (gridIds.length === 0) return null;
      return {
        mode: 'grids',
        gridIds,
        pageBreak,
      };
    }

    if (orderedSelectedRoomNames.length === 0) return null;
    return {
      mode: 'custom-summary',
      roomNames: orderedSelectedRoomNames,
    };
  }, [
    lastContentTab,
    orderedSelectedGridIds,
    orderedSelectedRoomNames,
    pageBreak,
    previewGridFilter,
  ]);

  if (!isOpen) return null;

  const activeFontOption = getFontOption(styleOptions.fontId);
  const dateHeader = formatWebUntisDayHeader(dateIso);

  const switchTab = (tab: PrintModalTab) => {
    setActiveTab(tab);
    if (tab === 'grids' || tab === 'summary') {
      setLastContentTab(tab);
    }
  };

  const toggleGrid = (id: RoomGroupId) => {
    setSelectedGrids((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const toggleRoom = (name: string) => {
    setSelectedRooms((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const toggleWholeGridRooms = (grid: GridDaySchedule) => {
    const names = grid.rooms.map((r) => r.name);
    const allSelected = names.every((n) => selectedRooms.has(n));
    setSelectedRooms((prev) => {
      const next = new Set(prev);
      if (allSelected) {
        for (const n of names) next.delete(n);
      } else {
        for (const n of names) next.add(n);
      }
      return next;
    });
  };

  const selectOccupiedRoomsOnly = () => {
    const next = new Set<string>();
    for (const g of grids) {
      for (const r of g.rooms) {
        if (r.occupiedSlotsCount > 0) next.add(r.name);
      }
    }
    setSelectedRooms(next);
  };

  const handlePrintGrids = () => {
    if (orderedSelectedGridIds.length === 0) return;
    onExecutePrint({
      mode: 'grids',
      gridIds: orderedSelectedGridIds,
      pageBreak,
    });
  };

  const handlePrintSummary = () => {
    if (orderedSelectedRoomNames.length === 0) return;
    onExecutePrint({
      mode: 'custom-summary',
      roomNames: orderedSelectedRoomNames,
    });
  };

  const effectivePrintTarget =
    activeTab === 'style' ? lastContentTab : activeTab;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="print-center-title"
      className="no-print fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/55 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`bg-white border border-slate-200 rounded-2xl shadow-2xl w-full max-h-[92vh] flex flex-col overflow-hidden transition-[max-width] duration-200 ${
          activeTab === 'style' ? 'max-w-6xl' : 'max-w-3xl'
        }`}
      >
        {/* Modal Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-4">
          <div>
            <h2
              id="print-center-title"
              className="text-base font-bold text-slate-900 tracking-tight"
            >
              Centro de impresión · {dateHeader}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Elige bloques o aulas concretas y personaliza tipografía, tamaño
              de letra y altura de los cuadros antes de imprimir en A4
              horizontal.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar centro de impresión"
            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 3 Mode Tabs */}
        <div className="px-6 pt-3.5 pb-3 border-b border-slate-100 bg-slate-50/70">
          <div className="grid grid-cols-3 gap-1.5 p-1 bg-slate-200/70 rounded-xl">
            <button
              type="button"
              onClick={() => switchTab('grids')}
              className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                activeTab === 'grids'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Layers className="w-3.5 h-3.5 shrink-0" />
              <span>Varios bloques</span>
            </button>
            <button
              type="button"
              onClick={() => switchTab('summary')}
              className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                activeTab === 'summary'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <FileSpreadsheet className="w-3.5 h-3.5 shrink-0" />
              <span>Sumario ({selectedRooms.size})</span>
            </button>
            <button
              type="button"
              onClick={() => switchTab('style')}
              className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                activeTab === 'style'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
              <span>Formato y tamaño</span>
            </button>
          </div>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto px-6 py-4">
          {activeTab === 'grids' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-slate-600">
                  Marca los edificios o apartados que deseas incluir en el mismo
                  documento de impresión:
                </p>
                <div className="flex items-center gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setSelectedGrids(grids.map((g) => g.id))}
                    className="font-medium text-slate-700 hover:text-slate-950 underline-offset-2 hover:underline cursor-pointer"
                  >
                    Seleccionar todos
                  </button>
                  <span className="text-slate-300" aria-hidden="true">
                    ·
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedGrids([])}
                    className="font-medium text-slate-500 hover:text-slate-800 underline-offset-2 hover:underline cursor-pointer"
                  >
                    Ninguno
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                {grids.map((g) => {
                  const checked = selectedGrids.includes(g.id);
                  const pct =
                    g.totalSlots > 0
                      ? Math.round((g.occupiedSlots / g.totalSlots) * 100)
                      : 0;
                  return (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => toggleGrid(g.id)}
                      className={`w-full px-4 py-3 rounded-xl border text-left flex items-center justify-between gap-4 transition-colors cursor-pointer ${
                        checked
                          ? 'bg-red-50/40 border-red-300 text-slate-900'
                          : 'bg-white border-slate-200 hover:bg-slate-50 text-slate-700'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        {checked ? (
                          <CheckSquare className="w-4 h-4 text-red-600 shrink-0" />
                        ) : (
                          <Square className="w-4 h-4 text-slate-400 shrink-0" />
                        )}
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-slate-900">
                            {g.title}
                          </div>
                          <div className="text-xs text-slate-500 truncate">
                            {g.subtitle} · {g.rooms.length}{' '}
                            {g.isSpecial ? 'espacios' : 'aulas'}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <div className="w-20 h-1.5 bg-slate-100 rounded-full overflow-hidden hidden sm:block">
                          <div
                            className="h-full bg-red-600 rounded-full"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <span className="text-xs font-mono tabular-nums text-slate-600 w-10 text-right">
                          {pct}%
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>

              <label className="flex items-center justify-between gap-3 pt-3 border-t border-slate-100 cursor-pointer">
                <div>
                  <span className="text-xs font-medium text-slate-800 block">
                    Un bloque por página A4 horizontal
                  </span>
                  <span className="text-[11px] text-slate-500">
                    Desactívalo si prefieres agrupar bloques pequeños en la
                    misma hoja.
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={pageBreak}
                  onChange={(e) => setPageBreak(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-red-600 focus:ring-red-600 cursor-pointer"
                />
              </label>
            </div>
          )}

          {activeTab === 'summary' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-slate-600">
                  Marca las aulas que deseas reunir en un único cuadrante de
                  impresión (08:00–20:30):
                </p>
                {selectedRooms.size > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setLastContentTab('summary');
                      setActiveTab('style');
                    }}
                    className="inline-flex items-center gap-1 text-xs font-medium text-red-700 hover:text-red-800 underline-offset-2 hover:underline cursor-pointer"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>Ver vista previa del cuadrante</span>
                  </button>
                )}
              </div>

              {/* Summary Controls Bar */}
              <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                <div className="relative flex-1 min-w-0">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={roomSearch}
                    onChange={(e) => setRoomSearch(e.target.value)}
                    placeholder="Filtrar aulas para seleccionar (ej. P3P2A, P4P14A, MAGNA...)"
                    aria-label="Filtrar aula para sumario"
                    className="w-full pl-8 pr-8 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:outline-none focus:ring-2 focus:ring-red-600 focus:border-transparent"
                  />
                  {roomSearch && (
                    <button
                      type="button"
                      onClick={() => setRoomSearch('')}
                      aria-label="Borrar filtro de aulas"
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-1.5 text-xs shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedRooms(new Set(allUniqueRoomNames))
                    }
                    className="px-2.5 py-1.5 font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                  >
                    Todas ({allUniqueRoomNames.length})
                  </button>
                  <button
                    type="button"
                    onClick={selectOccupiedRoomsOnly}
                    className="px-2.5 py-1.5 font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                  >
                    Solo ocupadas
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedRooms(new Set())}
                    className="px-2.5 py-1.5 font-medium text-slate-500 hover:text-slate-800 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                  >
                    Limpiar
                  </button>
                </div>
              </div>

              {/* Grouped Classroom Checklist */}
              <div className="space-y-4">
                {filteredModalGrids.length === 0 ? (
                  <p className="text-xs text-slate-500 text-center py-6">
                    No se encontraron aulas con ese criterio de búsqueda.
                  </p>
                ) : (
                  filteredModalGrids.map((g) => {
                    const names = g.rooms.map((r) => r.name);
                    const selectedInGrid = names.filter((n) =>
                      selectedRooms.has(n)
                    ).length;
                    const allInGridSelected =
                      names.length > 0 && selectedInGrid === names.length;

                    return (
                      <div
                        key={g.id}
                        className="border border-slate-200 rounded-xl overflow-hidden"
                      >
                        <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
                          <div className="text-xs font-semibold text-slate-800 tabular-nums">
                            {g.title}{' '}
                            <span className="font-mono font-normal text-slate-500">
                              ({selectedInGrid}/{names.length})
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => toggleWholeGridRooms(g)}
                            className="text-[11px] font-medium text-red-700 hover:text-red-800 cursor-pointer whitespace-nowrap"
                          >
                            {allInGridSelected
                              ? 'Quitar bloque'
                              : 'Marcar bloque'}
                          </button>
                        </div>
                        <div className="p-2.5 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-1.5">
                          {g.rooms.map((room) => {
                            const checked = selectedRooms.has(room.name);
                            return (
                              <button
                                key={`${g.id}-${room.name}`}
                                type="button"
                                onClick={() => toggleRoom(room.name)}
                                title={`${room.name} · ${room.occupiedSlotsCount} franjas ocupadas`}
                                className={`px-2.5 py-1.5 rounded-lg border text-left flex items-center justify-between gap-1.5 transition-colors cursor-pointer ${
                                  checked
                                    ? 'bg-red-50/60 border-red-300 text-slate-900'
                                    : 'bg-white border-slate-200 hover:bg-slate-50 text-slate-600'
                                }`}
                              >
                                <span className="inline-flex items-center gap-1.5 min-w-0">
                                  {checked ? (
                                    <CheckSquare className="w-3.5 h-3.5 text-red-600 shrink-0" />
                                  ) : (
                                    <Square className="w-3.5 h-3.5 text-slate-300 shrink-0" />
                                  )}
                                  <span className="font-mono text-[11px] truncate">
                                    {room.name}
                                  </span>
                                </span>
                                {room.occupiedSlotsCount > 0 && (
                                  <span className="font-mono tabular-nums text-[10px] text-red-700 shrink-0">
                                    {room.occupiedSlotsCount}
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {activeTab === 'style' && (
            <div className="grid grid-cols-1 lg:grid-cols-[330px_1fr] gap-5 items-start">
              {/* Left Column: Typography & Sizing Controls */}
              <div className="space-y-4">
                {/* Font Family Selector */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-xs font-semibold text-slate-800">
                      Formato de letra
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        onStyleOptionsChange(DEFAULT_PRINT_STYLE_OPTIONS)
                      }
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-slate-900 cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Restablecer</span>
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-1.5">
                    {PRINT_FONT_OPTIONS.map((font) => {
                      const active = styleOptions.fontId === font.id;
                      return (
                        <button
                          key={font.id}
                          type="button"
                          onClick={() =>
                            onStyleOptionsChange({
                              ...styleOptions,
                              fontId: font.id,
                            })
                          }
                          className={`px-3 py-2 rounded-xl border text-left transition-colors cursor-pointer flex items-center justify-between gap-2 ${
                            active
                              ? 'bg-red-50/50 border-red-400 ring-1 ring-red-200'
                              : 'bg-white border-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          <div className="min-w-0">
                            <div
                              className={`text-xs font-semibold text-slate-900 ${font.previewClass}`}
                            >
                              {font.label}
                            </div>
                            <div className="text-[11px] text-slate-500 truncate">
                              {font.description}
                            </div>
                          </div>
                          <span
                            className={`text-xs text-slate-600 tabular-nums shrink-0 ${font.previewClass}`}
                          >
                            Aa 306
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Font Size */}
                <div className="bg-slate-50/80 border border-slate-200/80 rounded-xl p-3 space-y-2.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <label
                      htmlFor="print-font-size-slider"
                      className="text-xs font-semibold text-slate-800"
                    >
                      Tamaño de la letra
                    </label>
                    <span className="font-mono tabular-nums text-xs font-semibold text-red-700">
                      {styleOptions.fontSizePt} pt
                    </span>
                  </div>
                  <input
                    id="print-font-size-slider"
                    type="range"
                    min={7}
                    max={14}
                    step={0.5}
                    value={styleOptions.fontSizePt}
                    onChange={(e) =>
                      onStyleOptionsChange({
                        ...styleOptions,
                        fontSizePt: Number(e.target.value),
                      })
                    }
                    className="w-full accent-red-600 cursor-pointer"
                  />
                  <div className="grid grid-cols-4 gap-1">
                    {FONT_SIZE_PRESETS.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() =>
                          onStyleOptionsChange({
                            ...styleOptions,
                            fontSizePt: preset.value,
                          })
                        }
                        className={`px-1 py-1 text-[11px] font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                          styleOptions.fontSizePt === preset.value
                            ? 'bg-slate-900 text-white'
                            : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Cell / Square Size */}
                <div className="bg-slate-50/80 border border-slate-200/80 rounded-xl p-3 space-y-2.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <label
                      htmlFor="print-cell-height-slider"
                      className="text-xs font-semibold text-slate-800"
                    >
                      Tamaño de los cuadros
                    </label>
                    <span className="font-mono tabular-nums text-xs font-semibold text-red-700">
                      {styleOptions.cellHeightPx} px
                    </span>
                  </div>
                  <input
                    id="print-cell-height-slider"
                    type="range"
                    min={14}
                    max={44}
                    step={2}
                    value={styleOptions.cellHeightPx}
                    onChange={(e) =>
                      onStyleOptionsChange({
                        ...styleOptions,
                        cellHeightPx: Number(e.target.value),
                      })
                    }
                    className="w-full accent-red-600 cursor-pointer"
                  />
                  <div className="grid grid-cols-4 gap-1">
                    {CELL_HEIGHT_PRESETS.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() =>
                          onStyleOptionsChange({
                            ...styleOptions,
                            cellHeightPx: preset.value,
                          })
                        }
                        className={`px-1 py-1 text-[11px] font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                          styleOptions.cellHeightPx === preset.value
                            ? 'bg-slate-900 text-white'
                            : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Room Column Width Control */}
                <div className="bg-slate-50/80 border border-slate-200/80 rounded-xl p-3 space-y-2">
                  <div className="flex items-baseline justify-between gap-2">
                    <label
                      htmlFor="print-room-col-slider"
                      className="text-xs font-semibold text-slate-800"
                    >
                      Ancho columna de aulas
                    </label>
                    <span className="font-mono tabular-nums text-xs font-semibold text-slate-700">
                      {styleOptions.roomColWidthPx} px
                    </span>
                  </div>
                  <input
                    id="print-room-col-slider"
                    type="range"
                    min={90}
                    max={210}
                    step={5}
                    value={styleOptions.roomColWidthPx}
                    onChange={(e) =>
                      onStyleOptionsChange({
                        ...styleOptions,
                        roomColWidthPx: Number(e.target.value),
                      })
                    }
                    className="w-full accent-red-600 cursor-pointer"
                  />
                  <p className="text-[11px] text-slate-500 leading-snug">
                    Amplíalo al subir la letra para leer los códigos completos
                    sin recortes.
                  </p>
                </div>
              </div>

              {/* Right Column: Live Faithful A4 Preview of the Selected Print Zone */}
              <div className="min-w-0 flex flex-col space-y-2.5">
                {/* Preview Toolbar: Zone Switcher + Optional Block Filter + Zoom */}
                <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                      <Eye className="w-3.5 h-3.5 text-red-600" />
                      <span>Vista previa real</span>
                    </span>

                    <div className="inline-flex items-center p-0.5 bg-slate-200/80 rounded-lg text-[11px] font-medium">
                      <button
                        type="button"
                        onClick={() => setLastContentTab('grids')}
                        className={`px-2 py-1 rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                          lastContentTab === 'grids'
                            ? 'bg-white text-slate-900 shadow-2xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Bloques ({orderedSelectedGridIds.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setLastContentTab('summary')}
                        className={`px-2 py-1 rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                          lastContentTab === 'summary'
                            ? 'bg-white text-slate-900 shadow-2xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Sumario ({orderedSelectedRoomNames.length})
                      </button>
                    </div>

                    {lastContentTab === 'grids' &&
                      orderedSelectedGridIds.length > 1 && (
                        <select
                          aria-label="Filtrar bloque en vista previa"
                          value={previewGridFilter}
                          onChange={(e) =>
                            setPreviewGridFilter(
                              e.target.value as RoomGroupId | 'ALL_SELECTED'
                            )
                          }
                          className="text-[11px] font-medium text-slate-700 bg-white border border-slate-200 rounded-lg px-2 py-1 focus:outline-none focus:ring-2 focus:ring-red-600 cursor-pointer"
                        >
                          <option value="ALL_SELECTED">
                            Todos los seleccionados (
                            {orderedSelectedGridIds.length})
                          </option>
                          {grids
                            .filter((g) =>
                              orderedSelectedGridIds.includes(g.id)
                            )
                            .map((g) => (
                              <option key={g.id} value={g.id}>
                                Solo {g.shortLabel}
                              </option>
                            ))}
                        </select>
                      )}
                  </div>

                  {/* Zoom Controls */}
                  <div
                    role="group"
                    aria-label="Zoom de la vista previa"
                    className="inline-flex items-center gap-0.5 bg-white border border-slate-200 rounded-lg p-0.5"
                  >
                    {PREVIEW_ZOOM_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setPreviewZoom(opt.id)}
                        className={`px-2 py-0.5 text-[11px] font-mono tabular-nums rounded-md transition-colors cursor-pointer ${
                          previewZoom === opt.id
                            ? 'bg-slate-900 text-white font-semibold'
                            : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* A4 Paper Preview Desk */}
                <div className="bg-slate-200/75 border border-slate-300/80 rounded-xl p-4 overflow-auto max-h-[58vh] lg:max-h-[62vh]">
                  {previewConfig ? (
                    <div
                      className={`print-preview-stage inline-block min-w-full ${
                        PREVIEW_ZOOM_OPTIONS.find((z) => z.id === previewZoom)
                          ?.className ?? 'print-preview-zoom-65'
                      }`}
                    >
                      <PrintDocumentContent
                        config={previewConfig}
                        grids={grids}
                        dateIso={dateIso}
                        subjectQuery={subjectQuery}
                        teacherQuery={teacherQuery}
                        isPreview
                      />
                    </div>
                  ) : (
                    <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-3">
                      <p className="text-sm font-semibold text-slate-900">
                        {lastContentTab === 'grids'
                          ? 'No hay bloques seleccionados para previsualizar'
                          : 'No hay aulas seleccionadas para el sumario'}
                      </p>
                      <p className="text-xs text-slate-500 max-w-sm mx-auto">
                        {lastContentTab === 'grids'
                          ? 'Marca al menos un edificio o apartado para ver exactamente cómo quedará al imprimir.'
                          : 'Selecciona las aulas que deseas incluir en el sumario para ver la hoja de impresión en directo.'}
                      </p>
                      <button
                        type="button"
                        onClick={() => switchTab(lastContentTab)}
                        className="px-3.5 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
                      >
                        {lastContentTab === 'grids'
                          ? 'Elegir bloques'
                          : 'Elegir aulas'}
                      </button>
                    </div>
                  )}
                </div>

                <p className="text-[11px] text-slate-500 flex flex-wrap items-center justify-between gap-2 px-0.5">
                  <span>
                    Los cambios de tipografía, letra y cuadros se reflejan al
                    instante sobre la zona elegida.
                  </span>
                  <span className="font-mono tabular-nums text-slate-600">
                    {activeFontOption.label} · {styleOptions.fontSizePt}pt ·{' '}
                    {styleOptions.cellHeightPx}px
                  </span>
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="px-6 py-4 border-t border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 tabular-nums">
            {effectivePrintTarget === 'grids' ? (
              <span className="font-medium text-slate-800">
                {selectedGrids.length}{' '}
                {selectedGrids.length === 1
                  ? 'bloque seleccionado'
                  : 'bloques seleccionados'}
              </span>
            ) : (
              <span className="font-medium text-slate-800">
                {selectedRooms.size}{' '}
                {selectedRooms.size === 1
                  ? 'aula seleccionada'
                  : 'aulas seleccionadas'}
              </span>
            )}
            <span className="text-slate-300" aria-hidden="true">
              ·
            </span>
            <button
              type="button"
              onClick={() => switchTab('style')}
              className="text-slate-600 hover:text-slate-900 underline-offset-2 hover:underline cursor-pointer"
            >
              {activeFontOption.label} · {styleOptions.fontSizePt}pt · Cuadros{' '}
              {styleOptions.cellHeightPx}px
            </button>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer"
            >
              Cancelar
            </button>
            {effectivePrintTarget === 'grids' ? (
              <button
                type="button"
                onClick={handlePrintGrids}
                disabled={selectedGrids.length === 0}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>
                  Imprimir{' '}
                  {selectedGrids.length === 1
                    ? '1 bloque'
                    : `${selectedGrids.length} bloques`}
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handlePrintSummary}
                disabled={selectedRooms.size === 0}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Imprimir sumario ({selectedRooms.size})</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
