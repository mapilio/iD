import { select as d3_select } from 'd3-selection';
import { dispatch as d3_dispatch, type Dispatch } from 'd3-dispatch';
import type { CoreOptions, CoreViewer, ImageDescriptor } from '@mapilio/viewer/core';
import { t } from '../core/localizer';
import { utilRebind } from '../util';
import type { coreContext } from '../core';
import type { PhotoFrame } from './pannellum_photo';


const viewerJS = 'mapilio/mapilio-viewer-core.min.js';

export interface MapilioPhoto {
    id: string;
    hash: string;
    filename: string;
    width: number;
    height: number;
    isPano: boolean | undefined;
    heading: number;
}

export interface MapilioPhotoFrame extends PhotoFrame<MapilioPhoto> {
    event: Pick<Dispatch<object, { viewerChanged: []; loaded: [isHD: boolean] }>, 'on'>;

    showPhotoFrame(selection: d3.Selection): MapilioPhotoFrame;
    setQuality(quality: CoreOptions['quality']): MapilioPhotoFrame;
}

function loadViewer(context: coreContext) {
    return new Promise<Event>((resolve, reject) => {
        const script = d3_select('head')
            .append('script')
            .attr('id', 'ideditor-mapilio-viewerjs')
            .attr('crossorigin', 'anonymous')
            .attr('src', context.asset(viewerJS))
            .on('load.mapilio', resolve)
            .on('error.mapilio', e => {
                script.remove();
                reject(e);
            });
    });
}

export async function mapilioPhotoFrame(context: coreContext, selection: d3.Selection<HTMLDivElement>) {
    if (!window.mapilio) await loadViewer(context);
    const { mapilioSource, mapilioFileUrl } = window.mapilio;

    const dispatch = d3_dispatch('viewerChanged', 'loaded');

    const module: MapilioPhotoFrame = function() {};
    module.event = utilRebind(module, dispatch, 'on');

    let _viewer: CoreViewer;
    let _photo: MapilioPhoto;
    let _keepOrientation: boolean | undefined;
    let _loading: Promise<void>;

    const frame = selection
        .append('div')
        .attr('class', 'photo-frame mapilio-frame')
        .classed('hide', true);

    context.ui().photoviewer.on('resize.mapilio', () => _viewer?.resize());

    async function loadPhoto({ id, hash, filename, width, height, isPano, heading }: MapilioPhoto) {
        const image: ImageDescriptor = isPano === undefined
            ? { url: mapilioFileUrl({ hash, filename }) }
            : {
                source: mapilioSource({ hash, filename, width, height }),
                projection: isPano ? 'equirectangular' : 'perspective'
            };

        await _viewer.show({ ...image, id, bearing: heading }, { keepView: _keepOrientation, transition: 'cut' });
    }

    module.showPhotoFrame = function() {
        frame.classed('hide', false);

        if (!_viewer) {
            _viewer = new window.mapilio.CoreViewer({
                container: frame.node()!,
                label: t('mapilio.title'),
                keyboard: false,
                gesture: 'greedy'
            });
            _viewer.on('view', () => dispatch.call('viewerChanged'));
            _viewer.on('load', ({ stage, limited }) => {
                if (stage === 'sharp') dispatch.call('loaded', this, !limited);
            });
        }

        return module;
    };

    module.hidePhotoFrame = function() {
        frame.classed('hide', true);

        return module;
    };

    module.setQuality = function(quality) {
        _viewer.setOptions({ quality });

        return module;
    };

    module.selectPhoto = function(photo, keepOrientation) {
        _photo = photo;
        _keepOrientation = keepOrientation;
        dispatch.call('viewerChanged');

        selection.selectAll('.photo-error').remove();
        selection
            .selectAll('.photo-spinner')
            .data([0])
            .enter()
            .append('svg')
            .attr('class', 'photo-spinner')
            .append('use')
            .attr('href', '#iD-spinner');

        const loading = loadPhoto(photo);
        _loading = loading;
        loading
            .catch(e => {
                if (loading !== _loading) return;
                console.error(e);
                frame.classed('hide', true);
                selection
                    .append('div')
                    .attr('class', 'photo-error')
                    .call(t.append('mapilio.load_error'));
            })
            .finally(() => {
                if (loading !== _loading) return;
                selection.selectAll('.photo-spinner').remove();
                dispatch.call('viewerChanged');
            });

        return module;
    };

    module.getYaw = function() {
        if (_photo.isPano === false) return 0;

        const { flat, yaw } = _viewer.getView();
        const shown = _viewer.getImage();
        if (shown?.id === _photo.id) return flat ? 0 : yaw;

        const isStepping = shown && _keepOrientation;
        return isStepping ? yaw + shown.bearing! - _photo.heading : 0;
    };

    module.getPitch = function() {
        return _viewer.getView().pitch;
    };

    module.getHfov = function() {
        return _viewer.getView().hfov;
    };

    return module;
}
