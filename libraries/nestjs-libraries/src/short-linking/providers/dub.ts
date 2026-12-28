import { ShortLinking } from '@gitroom/nestjs-libraries/short-linking/short-linking.interface';

const DUB_API_ENDPOINT = process.env.DUB_API_ENDPOINT || 'https://api.dub.co';
const DUB_SHORT_LINK_DOMAIN = process.env.DUB_SHORT_LINK_DOMAIN || 'dub.sh';

const getOptions = () => ({
  headers: {
    Authorization: `Bearer ${process.env.DUB_TOKEN}`,
    'Content-Type': 'application/json',
  },
});

export class Dub implements ShortLinking {
  shortLinkDomain = DUB_SHORT_LINK_DOMAIN;

  async linksStatistics(links: string[]) {
    return (await this.loadLinks(links)).map(({ tenantId, ...link }) => link);
  }

  // AlchemyAI: Dub keeps the organization that created each link (tenantId)
  async ownLinksStatistics(links: string[], organizationId: string) {
    return (await this.loadLinks(links))
      .filter(({ tenantId }) => tenantId === organizationId)
      .map(({ tenantId, ...link }) => link);
  }

  private async loadLinks(links: string[]) {
    return Promise.all(
      links.map(async (link) => {
        const response = await (
          await fetch(
            `${DUB_API_ENDPOINT}/links/info?domain=${
              this.shortLinkDomain
            }&key=${link.split('/').pop()}`,
            getOptions()
          )
        ).json();

        return {
          short: link,
          original: response.url,
          clicks: response.clicks,
          tenantId: response.tenantId,
        };
      })
    );
  }

  async convertLinkToShortLink(id: string, link: string) {
    const response = await fetch(`${DUB_API_ENDPOINT}/links`, {
      ...getOptions(),
      method: 'POST',
      body: JSON.stringify({
        url: link,
        tenantId: id,
        domain: this.shortLinkDomain,
      }),
    });

    const body = await response.json();
    if (!response.ok) {
      console.error(
        `Dub short link failed (${response.status}): ${JSON.stringify(body)}`
      );
    }

    return body.shortLink;
  }

  async convertShortLinkToLink(shortLink: string) {
    return await (
      await (
        await fetch(
          `${DUB_API_ENDPOINT}/links/info?domain=${shortLink}`,
          getOptions()
        )
      ).json()
    ).url;
  }

  // recursive functions that gets maximum 100 links per request if there are less than 100 links stop the recursion
  async getAllLinksStatistics(
    id: string,
    page = 1
  ): Promise<{ short: string; original: string; clicks: string }[]> {
    const response = await (
      await fetch(
        `${DUB_API_ENDPOINT}/links?tenantId=${id}&page=${page}&pageSize=100`,
        getOptions()
      )
    ).json();

    const mapLinks = response.links.map((link: any) => ({
      short: link,
      original: response.url,
      clicks: response.clicks,
    }));

    if (mapLinks.length < 100) {
      return mapLinks;
    }

    return [...mapLinks, ...(await this.getAllLinksStatistics(id, page + 1))];
  }
}
