/** Local songs and imported playlists shown in the Library tab. */

import * as React from 'react';
import {
  Alert,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import { AppIcon as Ionicons } from "../native/AppIcon";
import { useFocusEffect } from 'expo-router';
import { getArtistCatalogImage, getYouTubeMusicArtistProfile } from '@api';

import {
  deleteDownloadedTrack,
  deleteLocalPlaylist,
  getCachedArtistImage,
  getLibraryTracks,
  repairDownloadedTrackMetadata,
  groupLocalAlbums,
  getLocalPlaylists,
  removeCatalogTrack,
  toDownloadTrackInput,
  type LibraryTrack,
  type LocalPlaylist,
} from '@services';
import { useDownloads, useLibrarySelectedCategory, usePlayer } from '@context';
import { useDetailNavigation } from '@hooks';
import { BOTTOM_NAVIGATION_HEIGHT } from '@config';
import { LoggedPressable } from '../native';
import { PlaylistMosaic } from '../PlaylistMosaic';
import { TrackRow } from '../common/TrackRow';
import { ProgressiveFlatList } from '../common/ProgressiveList';
import { log } from '../../utils/appLogger';
import { rememberDetailPreview } from '../../services/navigation/detailPreview';
import { groupLibraryArtists } from '../../services/library/localCollections';
import { useFollowedArtistsStore } from '../../stores/useFollowedArtistsStore';
import { ArtistSearchRow } from '../Home/ArtistSearchRow';
import { LibrarySwipeRow } from './LibrarySwipeRow';
import { getMixProjects, deleteMixProject } from '../../services/mix/mixRepository';
import { formatMixTime, mixDuration, type MixProject } from '../../services/mix/mixTimeline';

const toPlayerTrack = (track: LibraryTrack) => ({
  ...track,
  spotifyId: track.spotifyId,
  title: track.title,
  artistName: track.artistName,
  albumName: track.albumName,
  imageURL: track.localImagePath || track.imageURL,
  localAudioPath: track.localAudioPath,
  streamUrl: track.audioUrl,
  duration_ms: track.duration_ms,
});

export const OfflineLibrary = ({ headerInset = 0 }: { headerInset?: number }) => {
  const followedArtists = useFollowedArtistsStore((state) => state.artists);
  const { openDetail } = useDetailNavigation();
  const [tracks, setTracks] = React.useState<LibraryTrack[]>([]);
  const [playlists, setPlaylists] = React.useState<LocalPlaylist[]>([]);
  const [mixes, setMixes] = React.useState<MixProject[]>([]);
  const [artistImageURLs, setArtistImageURLs] = React.useState<Record<string, string>>({});
  const [artistTrackCounts, setArtistTrackCounts] = React.useState<Record<string, number>>({});
  const [artistImageLoadLimit, setArtistImageLoadLimit] = React.useState(12);
  const [isRefreshing, setIsRefreshing] = React.useState(false);
  const requestedArtistImages = React.useRef(new Set<string>());
  const requestedArtistCounts = React.useRef(new Set<string>());
  const artistImageQueue = React.useRef<Promise<void>>(Promise.resolve());
  const isMountedRef = React.useRef(true);
  const libraryLoadRef = React.useRef<Promise<void> | null>(null);
  const metadataRepairRef = React.useRef(false);
  const openSwipeRow = React.useRef<(() => void) | null>(null);
  const closeSwipeRow = React.useCallback(() => { openSwipeRow.current?.(); openSwipeRow.current = null; }, []);
  const { playWithQueue, currentTrack, isPlaying: playerIsPlaying } = usePlayer((state) => ({
    playWithQueue: state.playWithQueue,
    currentTrack: state.currentTrack,
    isPlaying: state.playerState.isPlaying,
  }));
  const {
    cancelDownload,
    clearCompletedDownloads,
    downloads,
    enqueueDownloads,
    refreshDownloads,
  } = useDownloads();
  const downloadsById = React.useMemo(
    () => new Map(downloads.map((download) => [download.spotifyId, download])),
    [downloads]
  );
  const {
    libraryRevision,
    librarySearchQuery,
    librarySort,
    libraryView,
    refreshLibrary,
  } = useLibrarySelectedCategory();
  React.useEffect(() => { closeSwipeRow(); }, [libraryView, librarySearchQuery, librarySort, closeSwipeRow]);

  const loadLibrary = React.useCallback(async () => {
    if (libraryLoadRef.current) return libraryLoadRef.current;
    const request = Promise.all([
      getLibraryTracks().then((downloaded) => {
        if (isMountedRef.current) setTracks([...downloaded].reverse());
      }),
      getLocalPlaylists().then((localPlaylists) => {
        if (!isMountedRef.current) return;
        setPlaylists(
          [...localPlaylists].sort((a, b) =>
            b.updatedAt.localeCompare(a.updatedAt)
          )
        );
      }),
      getMixProjects().then((items) => { if (isMountedRef.current) setMixes(items); })
        .catch((error) => { log.error('mix library load failed', { error }); Alert.alert('Mix', 'Não foi possível carregar os mixes.'); }),
    ])
      .then(() => undefined)
      .finally(() => {
        if (libraryLoadRef.current === request) libraryLoadRef.current = null;
      });
    libraryLoadRef.current = request;
    return request;
  }, []);

  useFocusEffect(
    React.useCallback(() => {
      loadLibrary();
    }, [loadLibrary])
  );

  React.useEffect(() => {
    loadLibrary();
  }, [libraryRevision, loadLibrary]);

  const handleDelete = async (track: LibraryTrack) => {
    if (track.isDownloaded) {
      await deleteDownloadedTrack(track.spotifyId);
    } else {
      await cancelDownload(track.spotifyId);
      await removeCatalogTrack(track.spotifyId);
    }
    clearCompletedDownloads();
    refreshLibrary();
    await loadLibrary();
  };

  const handleDownload = React.useCallback(
    (track: LibraryTrack) => {
      if (track.isDownloaded) return;
      enqueueDownloads([toDownloadTrackInput(track)]);
    },
    [enqueueDownloads]
  );

  const confirmDeletePlaylist = (playlist: LocalPlaylist) => Alert.alert('Excluir playlist?',
    `"${playlist.title}" será removida. As músicas baixadas continuarão na biblioteca.`, [
      { text: 'Cancelar', style: 'cancel' },
      { text: 'Excluir', style: 'destructive', onPress: () => {
        void deleteLocalPlaylist(playlist.id).then(async () => {
          log.playlist('library playlist removed', { playlistId: playlist.id });
          refreshLibrary();
          await loadLibrary();
        }).catch((error) => {
          log.error('library playlist removal failed', { playlistId: playlist.id, error });
          Alert.alert('Não foi possível excluir', 'Tente novamente.');
        });
      } },
    ]);

  const handleRefresh = React.useCallback(async () => {
    const startedAt = Date.now();
    setIsRefreshing(true);
    try {
      await Promise.all([
        loadLibrary(),
        refreshDownloads(),
      ]);
      const remaining = 300 - (Date.now() - startedAt);
      if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
      refreshLibrary();
    } finally {
      setIsRefreshing(false);
    }
    if (!metadataRepairRef.current) {
      metadataRepairRef.current = true;
      void repairDownloadedTrackMetadata()
        .catch(() => {})
        .finally(() => {
          metadataRepairRef.current = false;
          void loadLibrary();
          refreshLibrary();
        });
    }
  }, [loadLibrary, refreshDownloads, refreshLibrary]);

  const refreshControl = (
    <RefreshControl
      tintColor="#FFFFFF"
      colors={['#1DB954']}
      refreshing={isRefreshing}
      progressViewOffset={headerInset}
      onRefresh={() => void handleRefresh()}
    />
  );

  const normalizedQuery = librarySearchQuery.trim().toLocaleLowerCase();
  const visibleTracks = React.useMemo(() => {
    const filtered = normalizedQuery
      ? tracks.filter((track) =>
          `${track.title} ${track.artistName}`
            .toLocaleLowerCase()
            .includes(normalizedQuery)
        )
      : tracks;

    return librarySort === 'title'
      ? [...filtered].sort((a, b) => a.title.localeCompare(b.title))
      : filtered;
  }, [librarySort, normalizedQuery, tracks]);
  const handlePlay = async (startIndex: number) => {
    await playWithQueue(
      visibleTracks.map(toPlayerTrack),
      startIndex,
      'library:songs'
    );
  };
  const visiblePlaylists = React.useMemo(() => {
    const filtered = normalizedQuery
      ? playlists.filter((playlist) =>
          playlist.title.toLocaleLowerCase().includes(normalizedQuery)
        )
      : playlists;

    return librarySort === 'title'
      ? [...filtered].sort((a, b) => a.title.localeCompare(b.title))
      : filtered;
  }, [librarySort, normalizedQuery, playlists]);
  const tracksById = React.useMemo(
    () => new Map(tracks.map((track) => [track.spotifyId, track])),
    [tracks]
  );
  const localAlbums = React.useMemo(() => groupLocalAlbums(tracks), [tracks]);
  const localArtists = React.useMemo(() => groupLibraryArtists(tracks, followedArtists), [tracks, followedArtists]);
  React.useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);
  const visibleCollections = React.useMemo(() => {
    const collections = libraryView === 'albums' ? localAlbums : localArtists;
    const filtered = normalizedQuery
      ? collections.filter((collection) =>
          `${collection.title} ${collection.subtitle}`
            .toLocaleLowerCase()
            .includes(normalizedQuery)
        )
      : collections;
    return librarySort === 'title'
      ? [...filtered].sort((first, second) => first.title.localeCompare(second.title))
      : filtered;
  }, [librarySort, libraryView, localAlbums, localArtists, normalizedQuery]);
  const artistsForImageLoad = React.useMemo(() => {
    if (libraryView !== 'artists') return [];
    const visibleIds = new Set(visibleCollections.slice(0, artistImageLoadLimit).map((item) => item.id));
    return localArtists.filter((artist) => visibleIds.has(artist.id));
  }, [artistImageLoadLimit, libraryView, localArtists, visibleCollections]);

  React.useEffect(() => {
    const artistsToLoad = artistsForImageLoad.filter(
      (artist) => artist.title && !artist.imageURL && !requestedArtistImages.current.has(artist.id)
    );
    if (artistsToLoad.length === 0) return;

    artistsToLoad.forEach((artist) => requestedArtistImages.current.add(artist.id));
    artistImageQueue.current = artistImageQueue.current.then(async () => {
      for (let index = 0; index < artistsToLoad.length; index += 4) {
        const images = await Promise.all(artistsToLoad.slice(index, index + 4).map(async (artist) => ({
          id: artist.id,
          imageURL: await getCachedArtistImage(
            artist.title,
            () => getArtistCatalogImage(artist.spotifyArtistId || artist.id, artist.title),
            [artist.id, artist.spotifyArtistId || '']
          ),
        })));
        if (!isMountedRef.current) return;
        const resolvedImages = images.filter(
          (image): image is { id: string; imageURL: string } => Boolean(image.imageURL)
        );
        if (resolvedImages.length) {
          setArtistImageURLs((current) => ({
            ...current,
            ...Object.fromEntries(resolvedImages.map((image) => [image.id, image.imageURL])),
          }));
        }
      }
    }).catch((error) => {
      artistsToLoad.forEach((artist) => requestedArtistImages.current.delete(artist.id));
      log.error('load library artist images failed', { error: String(error) });
    });
  }, [artistsForImageLoad]);

  React.useEffect(() => {
    if (libraryView !== 'artists' || !normalizedQuery) return;
    const visibleIds = new Set(visibleCollections.slice(0, 12).map((item) => item.id));
    const artistsToLoad = localArtists.filter(
      (artist) => visibleIds.has(artist.id) && artist.title && !requestedArtistCounts.current.has(artist.id)
    );
    if (!artistsToLoad.length) return;
    artistsToLoad.forEach((artist) => requestedArtistCounts.current.add(artist.id));
    void Promise.all(artistsToLoad.map(async (artist) => {
      try {
        const profile = await getYouTubeMusicArtistProfile(
          artist.routeId || artist.spotifyArtistId || artist.id
        );
        return { id: artist.id, count: profile.tracks.length };
      } catch {
        requestedArtistCounts.current.delete(artist.id);
        return null;
      }
    })).then((counts) => {
      if (!isMountedRef.current) return;
      const resolved = counts.filter(
        (value): value is { id: string; count: number } => Boolean(value)
      );
      if (!resolved.length) return;
      setArtistTrackCounts((current) => ({
        ...current,
        ...Object.fromEntries(resolved.map((value) => [value.id, value.count])),
      }));
    });
  }, [libraryView, localArtists, normalizedQuery, visibleCollections]);

  const renderTrack = ({ item, index }: { item: LibraryTrack; index: number }) => {
    const isCurrentTrack = currentTrack?.spotifyId === item.spotifyId;
    const isPlaying = isCurrentTrack && playerIsPlaying;
    const download = downloadsById.get(item.spotifyId);
    const isDownloading =
      download?.status === 'queued' ||
      download?.status === 'resolving' ||
      download?.status === 'downloading';
    const isComplete = item.isDownloaded || download?.status === 'completed';

    const row = (
      <TrackRow
        track={item}
        title={item.title}
        subtitle={item.artistName}
        imageURL={item.localImagePath || item.imageURL}
        active={isCurrentTrack}
        playing={isPlaying}
        downloadState={isComplete ? 'completed' : isDownloading ? 'active' : 'idle'}
        onPress={() => void handlePlay(index)}
        onDownload={() => handleDownload(item)}
      />
    );

    return (
      <LibrarySwipeRow label={item.isDownloaded ? `Remover download de ${item.title}` : `Remover ${item.title} da biblioteca`}
        onWillOpen={(close) => {
          if (openSwipeRow.current !== close) openSwipeRow.current?.();
          openSwipeRow.current = close;
        }} onRemove={() => { log.ui('library swipe remove', { trackId: item.spotifyId, downloaded: item.isDownloaded }); void handleDelete(item); }}>
        {row}
      </LibrarySwipeRow>
    );
  };

  const renderPlaylist = ({ item }: { item: LocalPlaylist }) => {
    const playlistTracks = item.trackIds
      .map((trackId) => tracksById.get(trackId))
      .filter((track): track is LibraryTrack => Boolean(track));
    const imageURLs = [...new Set([
      ...playlistTracks.map((track) => track.localImagePath || track.imageURL),
      ...(item.coverImageURLs || []),
    ].filter((url): url is string => Boolean(url)))];

    return (
      <LibrarySwipeRow label={`Excluir playlist ${item.title}`}
        onWillOpen={(close) => { if (openSwipeRow.current !== close) openSwipeRow.current?.(); openSwipeRow.current = close; }}
        onRemove={() => confirmDeletePlaylist(item)}>
      <LoggedPressable
        accessibilityRole="button"
        accessibilityLabel={`Abrir playlist ${item.title}`}
        onPress={() => {
          rememberDetailPreview('playlist', item.id, { title: item.title, imageURL: imageURLs[0],
            imageURLs: imageURLs.slice(0, 4), trackCount: item.trackIds.length });
          openDetail('playlist', item.id, 'library');
        }}
        style={styles.playlistItem}
      >
        <PlaylistMosaic imageURLs={imageURLs} size={62} />
        <View style={styles.playlistInfo}>
          <Text style={styles.playlistTitle} numberOfLines={1}>
            {item.title}
          </Text>
          <Text style={styles.playlistMeta} numberOfLines={1}>
            {playlistTracks.length} {playlistTracks.length === 1 ? 'música' : 'músicas'} ·{' '}
            {playlistTracks.filter((track) => track.isDownloaded).length} baixadas
          </Text>
        </View>
        <Ionicons name="chevron-forward" size={20} color="#8B8B8B" />
      </LoggedPressable>
      </LibrarySwipeRow>
    );
  };

  const renderCollection = ({ item }: { item: (typeof visibleCollections)[number] }) => {
    const isArtist = libraryView === 'artists';
    const imageURL = isArtist ? item.imageURL || artistImageURLs[item.id] || '' : item.imageURL;
    if (isArtist) {
      const artist = item as (typeof localArtists)[number];
      const id = artist.routeId || artist.spotifyArtistId || '';
      const routeId = /^[A-Za-z0-9]{22}$/.test(id) || id.startsWith('ytartist_') || id.startsWith('local_artist_')
        ? id : `local_artist_${encodeURIComponent(item.title)}`;
      return <ArtistSearchRow artist={{ type: 'artist', id: routeId, name: item.title, imageURL }}
        subtitle={artist.following ? 'Seguindo' : `${artistTrackCounts[item.id] ?? item.tracks.length} músicas`}
        onPress={() => openDetail('artist', routeId, 'library')} />;
    }
    return (
      <LoggedPressable
        accessibilityRole="button"
        accessibilityLabel={`Abrir álbum ${item.title}`}
        onPress={() => {
          rememberDetailPreview('album', `local_album_${encodeURIComponent(item.id)}`, {
            title: item.title, imageURL, subtitle: item.subtitle, trackCount: item.tracks.length,
            tracks: item.tracks.slice(0, 12).map((track) => ({ ...track, id: track.spotifyId,
              subtitle: track.artistName, durationMs: track.duration_ms, imageURL: track.localImagePath || track.imageURL })),
          });
          openDetail(
            'album',
            `local_album_${encodeURIComponent(item.id)}`,
            'library'
          );
        }}
        style={styles.playlistItem}
      >
        {imageURL ? (
          <Image
            cachePolicy="memory-disk"
            source={{ uri: imageURL }}
            style={styles.collectionCover}
          />
        ) : (
          <View style={[styles.collectionCover, styles.coverFallback]}>
            <Ionicons name="disc" size={22} color="#888" />
          </View>
        )}
        <View style={styles.playlistInfo}>
          <Text style={styles.playlistTitle} numberOfLines={1}>{item.title}</Text>
          <Text style={styles.playlistMeta} numberOfLines={1}>
            {item.subtitle}
          </Text>
        </View>
        <Ionicons name="chevron-forward" size={18} color="#8B8B8B" />
      </LoggedPressable>
    );
  };

  const visibleMixes = mixes.filter((mix) => !normalizedQuery || mix.title.toLocaleLowerCase().includes(normalizedQuery))
    .sort((a, b) => librarySort === 'title' ? a.title.localeCompare(b.title) : b.updatedAt.localeCompare(a.updatedAt));
  const renderMix = ({ item }: { item: MixProject }) => <LibrarySwipeRow label={`Excluir mix ${item.title}`}
    onWillOpen={(close) => { openSwipeRow.current?.(); openSwipeRow.current = close; }}
    onRemove={() => Alert.alert('Excluir mix?', `Excluir "${item.title}"? As músicas baixadas continuam na biblioteca.`, [
      { text: 'Cancelar', style: 'cancel' }, { text: 'Excluir', style: 'destructive', onPress: () => {
        void deleteMixProject(item.id).then(() => { refreshLibrary(); void loadLibrary(); })
          .catch(() => Alert.alert('Mix', 'Não foi possível excluir o mix.'));
      } },
    ])}>
    <LoggedPressable accessibilityRole="button" accessibilityLabel={`Abrir mix ${item.title}`} onPress={() => openDetail('playlist', item.id, 'library')} style={styles.playlistItem}>
      <PlaylistMosaic imageURLs={item.tracks.map((track) => tracksById.get(track.spotifyId)?.localImagePath || track.imageURL).filter(Boolean).slice(0, 4)} size={62} />
      <View style={styles.playlistInfo}><Text numberOfLines={1} style={styles.playlistTitle}>{item.title}</Text>
        <Text style={styles.playlistMeta}>Mix · {item.clips.length} clipes · {formatMixTime(mixDuration(item.clips))}</Text></View>
      <Ionicons name="chevron-forward" size={20} color="#8B8B8B" />
    </LoggedPressable>
  </LibrarySwipeRow>;

  const noResults = (
    <View style={styles.searchEmpty}>
      <Text style={styles.searchEmptyText}>
        {libraryView === 'songs'
          ? 'Nenhuma música encontrada'
          : libraryView === 'playlists'
            ? 'Nenhuma playlist encontrada'
            : libraryView === 'mixes' ? 'Nenhum mix encontrado'
            : libraryView === 'albums'
              ? 'Nenhum álbum encontrado'
              : 'Nenhum artista encontrado'}
      </Text>
    </View>
  );

  if (libraryView === 'songs' && tracks.length === 0) {
    return (
      <ScrollView
        style={styles.container}
        contentContainerStyle={[styles.emptyContainer, styles.emptyScrollable, { paddingTop: headerInset + 40, paddingBottom: BOTTOM_NAVIGATION_HEIGHT + 96 }]}
        contentInsetAdjustmentBehavior="never"
        refreshControl={refreshControl}
        showsVerticalScrollIndicator={false}
        alwaysBounceVertical
        overScrollMode="always"
      >
        <Ionicons name="musical-notes-outline" size={56} color="#666" />
        <Text style={styles.emptyTitle}>Sua biblioteca está vazia</Text>
        <Text style={styles.emptySubtitle}>
          Toque no botão + para adicionar músicas, playlists e álbuns. O download é opcional.
        </Text>
      </ScrollView>
    );
  }

  return (
    <View style={styles.container}>
      {libraryView === 'songs' ? (
        <ProgressiveFlatList
          listKey={`songs:${librarySearchQuery}:${librarySort}`}
          data={visibleTracks}
          renderItem={renderTrack}
          keyExtractor={(item) => item.spotifyId}
          contentContainerStyle={[
            styles.list,
            styles.songList, { paddingTop: headerInset },
            visibleTracks.length === 0 && styles.listEmpty,
          ]}
          ListEmptyComponent={noResults}
          showsVerticalScrollIndicator={false}
          onScrollBeginDrag={closeSwipeRow}
          refreshControl={refreshControl}
          contentInsetAdjustmentBehavior="never"
        />
      ) : libraryView === 'playlists' ? (
        <ProgressiveFlatList
          listKey={`playlists:${librarySearchQuery}:${librarySort}`}
          testID="library-playlists-list"
          data={visiblePlaylists}
          onScrollBeginDrag={closeSwipeRow}
          renderItem={renderPlaylist}
          keyExtractor={(item) => item.id}
          contentContainerStyle={[
            styles.list, { paddingTop: headerInset },
            visiblePlaylists.length === 0 && styles.listEmpty,
          ]}
          ListEmptyComponent={noResults}
          showsVerticalScrollIndicator={false}
          refreshControl={refreshControl}
          contentInsetAdjustmentBehavior="never"
        />
      ) : libraryView === 'mixes' ? (
        <ProgressiveFlatList listKey={`mixes:${librarySearchQuery}:${librarySort}`} data={visibleMixes}
          renderItem={renderMix} keyExtractor={(item) => item.id} onScrollBeginDrag={closeSwipeRow}
          contentContainerStyle={[styles.list, { paddingTop: headerInset }, !visibleMixes.length && styles.listEmpty]} ListEmptyComponent={noResults}
          showsVerticalScrollIndicator={false} refreshControl={refreshControl} contentInsetAdjustmentBehavior="never" />
      ) : (
        <ProgressiveFlatList
          listKey={`${libraryView}:${librarySearchQuery}:${librarySort}`}
          data={visibleCollections}
          renderItem={renderCollection}
          keyExtractor={(item) => item.id}
          onEndReached={() => {
            if (libraryView === 'artists') {
              setArtistImageLoadLimit((current) => Math.min(localArtists.length, current + 12));
            }
          }}
          onEndReachedThreshold={0.4}
          contentContainerStyle={[
            styles.list, { paddingTop: headerInset },
            visibleCollections.length === 0 && styles.listEmpty,
          ]}
          ListEmptyComponent={noResults}
          showsVerticalScrollIndicator={false}
          refreshControl={refreshControl}
          contentInsetAdjustmentBehavior="never"
        />
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#121212',
  },
  list: {
    paddingHorizontal: 12,
    paddingBottom: BOTTOM_NAVIGATION_HEIGHT + 96,
  },
  listEmpty: {
    flexGrow: 1,
  },
  songList: {
    paddingHorizontal: 0,
  },
  collectionCover: {
    width: 62,
    height: 62,
    borderRadius: 0,
  },
  artistCover: {
    borderRadius: 31,
  },
  coverFallback: {
    backgroundColor: '#282828',
    alignItems: 'center',
    justifyContent: 'center',
  },
  playlistItem: {
    minHeight: 82,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255,255,255,0.12)',
  },
  playlistInfo: {
    flex: 1,
    gap: 4,
  },
  playlistTitle: {
    color: '#FFFFFF',
    fontFamily: 'SF-Semibold',
    fontSize: 16,
  },
  playlistMeta: {
    color: 'rgba(255,255,255,0.62)',
    fontFamily: 'SF-Regular',
    fontSize: 12,
  },
  searchEmpty: {
    alignItems: 'center',
    paddingTop: 36,
  },
  searchEmptyText: {
    color: 'rgba(255, 255, 255, 0.6)',
    fontFamily: 'SF-Regular',
    fontSize: 14,
  },
  emptyContainer: {
    flex: 1,
    backgroundColor: '#121212',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 40,
    gap: 12,
  },
  emptyScrollable: {
    flexGrow: 1,
  },
  emptyTitle: {
    color: '#FFFFFF',
    fontSize: 18,
    fontFamily: 'SF-Semibold',
    textAlign: 'center',
  },
  emptySubtitle: {
    color: 'rgba(255, 255, 255, 0.6)',
    fontSize: 14,
    fontFamily: 'SF-Regular',
    textAlign: 'center',
    lineHeight: 20,
  },
});
