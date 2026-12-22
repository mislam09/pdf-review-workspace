using Microsoft.EntityFrameworkCore;
using PdfReviewWorkspace.Api.Persistence;

namespace PdfReviewWorkspace.Api.Review;

/// <summary>Display names for a set of authors, looked up once per response.</summary>
public sealed class AuthorNames
{
    private readonly Dictionary<Guid, string> names;

    private AuthorNames(Dictionary<Guid, string> names) => this.names = names;

    public static async Task<AuthorNames> LoadAsync(AppDbContext db, IEnumerable<Guid> authorIds, CancellationToken cancellationToken)
    {
        var ids = authorIds.Distinct().ToList();
        return new AuthorNames(await db.Users
            .Where(user => ids.Contains(user.Id))
            .ToDictionaryAsync(user => user.Id, user => user.DisplayName, cancellationToken));
    }

    public AnnotationDto ToDto(Annotation mark) => AnnotationDto.From(mark, names[mark.AuthorId]);

    public ReplyDto ToDto(Reply reply) => ReplyDto.From(reply, names[reply.AuthorId]);

    public CurrentEntityDto ToDto(IReviewEntity entity) => entity switch
    {
        Annotation mark => new CurrentEntityDto(EntityType.Annotation, ToDto(mark), null),
        Reply reply => new CurrentEntityDto(EntityType.Reply, null, ToDto(reply)),
        _ => throw new ArgumentOutOfRangeException(nameof(entity)),
    };
}
