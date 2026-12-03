import { Grid, Map as MapIcon } from 'lucide-react';

interface LoadNetworkActionButtonsProps {
  onLoadFromMapArea?: () => void;
  onUseSampleCity: () => void;
}

/**
 * Road-network loading actions with zero file upload:
 * directs users to load OpenStreetMap roads from the Leaflet map area
 * or generate the fallback SAMPLE city grid.
 */
export default function LoadNetworkActionButtons({
  onLoadFromMapArea,
  onUseSampleCity,
}: LoadNetworkActionButtonsProps) {
  return (
    <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
      {onLoadFromMapArea && (
        <button
          type="button"
          onClick={onLoadFromMapArea}
          className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-blue-800 whitespace-nowrap cursor-pointer"
        >
          <MapIcon className="h-3.5 w-3.5" aria-hidden="true" />
          Open Traffic Map (OpenStreetMap)
        </button>
      )}
      <button
        type="button"
        onClick={onUseSampleCity}
        className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
          onLoadFromMapArea
            ? 'border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
            : 'bg-blue-700 text-white hover:bg-blue-800'
        }`}
      >
        <Grid className="h-3.5 w-3.5" aria-hidden="true" />
        Use sample city (SAMPLE)
      </button>
    </div>
  );
}
