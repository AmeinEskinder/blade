# For scripts to source. With BLESS, a checkout of Bless, its tags are what Blood finds in a cache of our own, and
# node_modules has a link to it.
if [[ -n ${BLESS-} ]]; then
    cache=${XDG_CACHE_HOME:-$HOME/.cache}
    BLESS=$(realpath "$BLESS") BLOOD_PKG_CACHE=$cache/blade/with-bless-$(basename "$PWD")
    export BLESS BLOOD_PKG_CACHE
    if [[ ! -d $BLOOD_PKG_CACHE ]]; then mkdir -p "$cache/blade" && cp -a "$cache/blood/v1/pkgs" "$BLOOD_PKG_CACHE"; fi
    url=https://github.com/ryuzcorp/bless.git
    for repository in "$BLOOD_PKG_CACHE"/git/*.git; do
        [[ $(git -C "$repository" config remote.origin.url) == "$url" ]] || continue
        rm -rf "$repository"
        git clone -q --bare "$BLESS" "$repository"
        git -C "$repository" remote set-url origin "$url"
    done
    rm -rf node_modules/bless && mkdir -p node_modules && ln -s "$BLESS" node_modules/bless
fi
